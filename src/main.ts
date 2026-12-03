import './styles.css';
import {
  BatchImageItem,
  CompressionSettings,
  DEFAULT_SETTINGS,
  IMAGE_PRESETS,
  OutputImageFormat,
  ResizeMode,
  buildBatchZip,
  computeSavingsPercent,
  createSampleDemoImage,
  detectAvifEncodeSupport,
  formatBytes,
  loadImageElement,
  processImageLocally,
} from './image-engine';

interface AppState {
  theme: 'dark' | 'light';
  avifSupported: boolean;
  settings: CompressionSettings;
  items: BatchImageItem[];
  selectedId: string | null;
  compareSplit: number; // 0..100
  isZipping: boolean;
}

const THEME_KEY = 'pixelforge.theme.v1';

function loadTheme(): 'dark' | 'light' {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    // ignore
  }
  return 'dark';
}

const state: AppState = {
  theme: loadTheme(),
  avifSupported: false,
  settings: { ...DEFAULT_SETTINGS },
  items: [],
  selectedId: null,
  compareSplit: 50,
  isZipping: false,
};

let reprocessTimer: number | null = null;
let toastTimer: number | null = null;
let processGeneration = 0;

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg: string): void {
  const existing = document.getElementById('pf-toast-el');
  if (existing) {
    existing.textContent = msg;
  } else {
    const el = document.createElement('div');
    el.id = 'pf-toast-el';
    el.className = 'pf-toast';
    el.setAttribute('role', 'status');
    el.textContent = msg;
    document.body.appendChild(el);
  }
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    document.getElementById('pf-toast-el')?.remove();
  }, 2400);
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function revokeItemUrls(item: BatchImageItem): void {
  URL.revokeObjectURL(item.originalUrl);
  if (item.result?.objectUrl) URL.revokeObjectURL(item.result.objectUrl);
}

async function addFiles(files: FileList | Blob[], names?: string[]): Promise<void> {
  const list = Array.from(files);
  if (list.length === 0) return;

  let added = 0;
  for (let i = 0; i < list.length; i++) {
    const blob = list[i];
    const name =
      names?.[i] ?? (blob instanceof File && blob.name ? blob.name : `pasted-image-${Date.now()}.png`);
    if (blob.type && !blob.type.startsWith('image/')) continue;

    const originalUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImageElement(originalUrl);
      const item: BatchImageItem = {
        id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        originalFile: blob,
        originalName: name,
        originalSize: blob.size,
        originalUrl,
        originalWidth: img.naturalWidth || 1,
        originalHeight: img.naturalHeight || 1,
        status: 'processing',
      };
      state.items.unshift(item);
      if (!state.selectedId) state.selectedId = item.id;
      added++;
      renderApp();
      void processSingleItem(item, processGeneration);
    } catch {
      URL.revokeObjectURL(originalUrl);
      showToast(`Skipped "${name}" — unsupported or unreadable image.`);
    }
  }

  if (added > 0) {
    state.selectedId = state.items[0].id;
    renderApp();
  }
}

async function processSingleItem(item: BatchImageItem, gen: number): Promise<void> {
  item.status = 'processing';
  item.error = undefined;
  try {
    const nextRes = await processImageLocally(
      item.originalUrl,
      item.originalName,
      item.originalWidth,
      item.originalHeight,
      state.settings,
    );
    if (gen !== processGeneration) {
      URL.revokeObjectURL(nextRes.objectUrl);
      return;
    }
    if (item.result?.objectUrl) URL.revokeObjectURL(item.result.objectUrl);
    item.result = nextRes;
    item.status = 'done';
  } catch (err) {
    if (gen !== processGeneration) return;
    item.status = 'error';
    item.error = err instanceof Error ? err.message : 'Compression failed';
  }
  renderApp();
}

function scheduleReprocessAll(): void {
  if (reprocessTimer !== null) window.clearTimeout(reprocessTimer);
  reprocessTimer = window.setTimeout(() => {
    processGeneration += 1;
    const gen = processGeneration;
    for (const item of state.items) {
      void processSingleItem(item, gen);
    }
  }, 110);
}

function renderCompareCard(selected: BatchImageItem | undefined): string {
  if (!selected || !selected.result) return '';
  const res = selected.result;
  const savedPct = computeSavingsPercent(selected.originalSize, res.sizeBytes);
  const savedLabel = savedPct >= 0 ? `-${savedPct}%` : `+${Math.abs(savedPct)}%`;
  const split = state.compareSplit;

  return `
    <section class="pf-card" aria-label="Before and after comparison">
      <div class="pf-card-title">
        <span>Before / After Inspector — ${esc(selected.originalName)}</span>
        <span class="pf-savings-pill ${savedPct >= 0 ? 'saved' : 'larger'}" data-testid="compare-savings">${savedLabel} · ${res.durationMs}ms</span>
      </div>
      <div class="pf-compare-stage" id="pf-compare-stage" data-testid="compare-stage">
        <img class="pf-compare-img" src="${selected.originalUrl}" alt="Original image" />
        <img
          class="pf-compare-img"
          id="pf-compare-after"
          src="${res.objectUrl}"
          alt="Compressed image"
          style="clip-path: inset(0 0 0 ${split}%);"
        />
        <div class="pf-compare-divider" id="pf-compare-divider" style="left: ${split}%;"></div>
        <div class="pf-compare-knob" id="pf-compare-knob" style="left: ${split}%;">⇄</div>
        <div class="pf-compare-tag pf-compare-tag--left">
          Original · ${formatBytes(selected.originalSize)} (${selected.originalWidth}×${selected.originalHeight})
        </div>
        <div class="pf-compare-tag pf-compare-tag--right">
          ${res.actualMime.replace('image/', '').toUpperCase()} · ${formatBytes(res.sizeBytes)} (${res.width}×${res.height})
        </div>
      </div>
      <input
        type="range"
        min="0"
        max="100"
        value="${split}"
        class="pf-compare-range"
        id="pf-compare-range"
        aria-label="Drag to compare original and compressed image"
      />
    </section>`;
}

function renderQueueCard(): string {
  if (state.items.length === 0) return '';

  const totalOrig = state.items.reduce((acc, i) => acc + i.originalSize, 0);
  const doneItems = state.items.filter((i) => i.status === 'done' && i.result);
  const totalComp = doneItems.reduce((acc, i) => acc + (i.result?.sizeBytes ?? 0), 0);
  const totalSavedPct = doneItems.length > 0 ? computeSavingsPercent(totalOrig, totalComp) : 0;

  return `
    <section class="pf-card" aria-label="Image batch queue">
      <div class="pf-batch-summary">
        <div>
          <strong>${state.items.length} image${state.items.length === 1 ? '' : 's'}</strong> ·
          ${formatBytes(totalOrig)} &rarr; <strong>${formatBytes(totalComp)}</strong>
          ${
            doneItems.length > 0
              ? `<span class="pf-savings-pill ${totalSavedPct >= 0 ? 'saved' : 'larger'}" style="margin-left:6px;">
                   ${totalSavedPct >= 0 ? `Saved ${totalSavedPct}%` : `+${Math.abs(totalSavedPct)}%`}
                 </span>`
              : ''
          }
        </div>
        <div class="pf-actions">
          <button type="button" class="pf-btn pf-btn--primary pf-btn--sm" id="pf-zip-btn" data-testid="download-zip-btn" ${doneItems.length === 0 || state.isZipping ? 'disabled' : ''}>
            ${state.isZipping ? 'Building ZIP...' : `Download All ZIP (${doneItems.length})`}
          </button>
          <button type="button" class="pf-btn pf-btn--sm pf-btn--danger" id="pf-clear-all-btn">Clear All</button>
        </div>
      </div>

      <div class="pf-queue-list">
        ${state.items
          .map((item) => {
            const r = item.result;
            const pct = r ? computeSavingsPercent(item.originalSize, r.sizeBytes) : 0;
            return `
              <div class="pf-queue-row ${item.id === state.selectedId ? 'selected' : ''}" data-select-item="${item.id}" data-testid="queue-row">
                <img class="pf-thumb" src="${r?.objectUrl ?? item.originalUrl}" alt="" />
                <div class="pf-row-info">
                  <div class="pf-row-name">${esc(r?.outputFileName ?? item.originalName)}</div>
                  <div class="pf-row-meta">
                    ${
                      item.status === 'processing'
                        ? '<span>Compressing locally...</span>'
                        : item.status === 'error'
                          ? `<span style="color:var(--danger)">${esc(item.error ?? 'Failed')}</span>`
                          : `<span>${formatBytes(item.originalSize)} &rarr; <strong>${formatBytes(r!.sizeBytes)}</strong></span>
                             <span>${r!.width}×${r!.height}</span>
                             <span class="pf-savings-pill ${pct >= 0 ? 'saved' : 'larger'}">${pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`}</span>`
                    }
                  </div>
                </div>
                <div class="pf-actions">
                  ${
                    r
                      ? `<button type="button" class="pf-btn pf-btn--sm pf-btn--primary" data-dl-item="${item.id}" data-testid="download-item-btn">Download</button>`
                      : ''
                  }
                  <button type="button" class="pf-btn pf-btn--sm pf-btn--danger" data-del-item="${item.id}" aria-label="Remove image">✕</button>
                </div>
              </div>`;
          })
          .join('')}
      </div>
    </section>`;
}

function renderApp(): void {
  document.documentElement.setAttribute('data-theme', state.theme);
  const root = document.getElementById('app');
  if (!root) return;

  const s = state.settings;
  const selected = state.items.find((i) => i.id === state.selectedId) ?? state.items[0];

  root.innerHTML = `
    <header class="pf-header">
      <div class="pf-header-inner">
        <a href="#top" class="pf-brand">
          <div class="pf-logo" aria-hidden="true">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <rect x="3" y="4" width="18" height="16" rx="3"/>
              <circle cx="9" cy="10" r="2"/>
              <path d="M5 18l5-5 4 4 3-3 4 4"/>
            </svg>
          </div>
          <div>
            <span class="pf-brand-title">PixelForge</span>
            <span class="pf-brand-sub">Batch Image Compressor, Converter &amp; EXIF Stripper</span>
          </div>
        </a>

        <div class="pf-actions">
          <button type="button" class="pf-btn pf-btn--sm" id="pf-load-sample-btn" data-testid="load-sample-btn">
            Load Sample Photo
          </button>
          <button type="button" class="pf-btn pf-btn--icon" id="pf-theme-btn" aria-label="Toggle color theme" title="Toggle Dark/Light Theme">
            ${state.theme === 'dark' ? '☀' : '☾'}
          </button>
          <a href="https://halim-azizi.github.io/#my-apps" class="pf-btn pf-btn--sm">← Portfolio</a>
        </div>
      </div>
    </header>

    <main class="pf-main">
      <div class="pf-privacy-bar">
        <div><strong>100% Private Local Processing:</strong> Zero uploads to any server. Re-encoding automatically strips hidden EXIF, GPS location &amp; camera metadata.</div>
        <div>Batch ZIP · Free &amp; Open Source</div>
      </div>

      <div class="pf-layout">
        <div>
          <section class="pf-card">
            <div class="pf-dropzone" id="pf-dropzone" tabindex="0" role="button" aria-label="Drop or select images to compress">
              <div style="font-size:16px;font-weight:800;margin-bottom:6px;">Drop Images Here or Click to Browse</div>
              <div style="font-size:13px;color:var(--text-muted);margin-bottom:14px;">
                Batch convert &amp; compress PNG, JPG, WebP, AVIF, GIF, or SVG — or press <strong>Ctrl+V</strong> to paste a screenshot
              </div>
              <div class="pf-actions" style="justify-content:center;">
                <span class="pf-btn pf-btn--primary pf-btn--sm">Select Images</span>
              </div>
              <input type="file" id="pf-file-input" class="sr-only" accept="image/*" multiple />
            </div>
          </section>

          ${renderCompareCard(selected)}
          ${renderQueueCard()}
        </div>

        <aside class="pf-sticky">
          <section class="pf-card" aria-label="Compression and conversion settings">
            <h2 class="pf-card-title">
              <span>Output Settings</span>
              <button type="button" class="pf-btn pf-btn--sm" id="pf-reset-settings-btn">Reset</button>
            </h2>

            <div class="pf-field">
              <label>Quick Presets</label>
              <div class="pf-chip-grid">
                ${IMAGE_PRESETS.map(
                  (p) => `<button type="button" class="pf-chip" data-preset="${p.id}">${esc(p.label)}</button>`,
                ).join('')}
              </div>
            </div>

            <div class="pf-field">
              <label for="pf-format">Output Format</label>
              <select id="pf-format" class="pf-select" data-testid="format-select">
                <option value="image/webp" ${s.format === 'image/webp' ? 'selected' : ''}>WebP (Best Web Compression)</option>
                <option value="image/jpeg" ${s.format === 'image/jpeg' ? 'selected' : ''}>JPEG (Universal Photos)</option>
                <option value="image/png" ${s.format === 'image/png' ? 'selected' : ''}>PNG (Lossless + Alpha)</option>
                ${
                  state.avifSupported
                    ? `<option value="image/avif" ${s.format === 'image/avif' ? 'selected' : ''}>AVIF (Next-Gen Ultra Small)</option>`
                    : ''
                }
              </select>
            </div>

            ${
              s.format !== 'image/png'
                ? `
              <div class="pf-field">
                <label for="pf-quality">Quality: <strong id="pf-quality-val">${Math.round(s.quality * 100)}%</strong></label>
                <input id="pf-quality" type="range" min="10" max="100" value="${Math.round(s.quality * 100)}" data-testid="quality-slider" />
              </div>`
                : `<div style="font-size:12px;color:var(--text-muted);margin-bottom:14px;">PNG is lossless — combine with Resize or switch to WebP for maximum size reduction.</div>`
            }

            ${
              s.format === 'image/jpeg'
                ? `
              <div class="pf-field">
                <label for="pf-jpeg-bg">Background Fill (for transparent PNGs)</label>
                <input id="pf-jpeg-bg" type="color" value="${esc(s.jpegBgColor)}" style="width:48px;height:34px;border-radius:8px;border:1px solid var(--border-subtle);background:var(--bg-input);" />
              </div>`
                : ''
            }

            <div class="pf-field">
              <label for="pf-resize-mode">Resize Dimensions</label>
              <select id="pf-resize-mode" class="pf-select">
                <option value="none" ${s.resizeMode === 'none' ? 'selected' : ''}>Keep Original Size</option>
                <option value="maxWidth" ${s.resizeMode === 'maxWidth' ? 'selected' : ''}>Fit Max Width (px)</option>
                <option value="maxHeight" ${s.resizeMode === 'maxHeight' ? 'selected' : ''}>Fit Max Height (px)</option>
                <option value="percent" ${s.resizeMode === 'percent' ? 'selected' : ''}>Scale by Percentage (%)</option>
              </select>
            </div>

            ${
              s.resizeMode === 'maxWidth'
                ? `<div class="pf-field">
                     <label for="pf-max-w">Max Width (px)</label>
                     <input id="pf-max-w" type="number" min="16" max="12000" class="pf-input" value="${s.maxWidth}" />
                   </div>`
                : s.resizeMode === 'maxHeight'
                  ? `<div class="pf-field">
                       <label for="pf-max-h">Max Height (px)</label>
                       <input id="pf-max-h" type="number" min="16" max="12000" class="pf-input" value="${s.maxHeight}" />
                     </div>`
                  : s.resizeMode === 'percent'
                    ? `<div class="pf-field">
                         <label for="pf-scale-pct">Scale: <strong>${s.scalePercent}%</strong></label>
                         <input id="pf-scale-pct" type="range" min="10" max="100" value="${s.scalePercent}" />
                       </div>`
                    : ''
            }

            <div class="pf-field" style="margin-bottom:0;">
              <label>Orientation &amp; Flip (${s.rotation}°${s.flipHorizontal ? ' · Flipped' : ''})</label>
              <div class="pf-actions">
                <button type="button" class="pf-btn pf-btn--sm" id="pf-rot-ccw">↺ 90°</button>
                <button type="button" class="pf-btn pf-btn--sm" id="pf-rot-cw">↻ 90°</button>
                <button type="button" class="pf-btn pf-btn--sm" id="pf-flip-h">⇄ Flip H</button>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </main>
  `;

  bindEvents();
}

function updateCompareSliderDom(pct: number): void {
  state.compareSplit = Math.max(0, Math.min(100, pct));
  const after = document.getElementById('pf-compare-after');
  const div = document.getElementById('pf-compare-divider');
  const knob = document.getElementById('pf-compare-knob');
  const range = document.getElementById('pf-compare-range') as HTMLInputElement | null;
  if (after) after.style.clipPath = `inset(0 0 0 ${state.compareSplit}%)`;
  if (div) div.style.left = `${state.compareSplit}%`;
  if (knob) knob.style.left = `${state.compareSplit}%`;
  if (range) range.value = String(Math.round(state.compareSplit));
}

function bindEvents(): void {
  document.getElementById('pf-theme-btn')?.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch {
      // ignore
    }
    renderApp();
  });

  document.getElementById('pf-load-sample-btn')?.addEventListener('click', async () => {
    try {
      const sample = await createSampleDemoImage();
      await addFiles([sample.blob], [sample.name]);
      showToast('Loaded 1600×1000 sample photo!');
    } catch {
      showToast('Could not generate sample photo.');
    }
  });

  const dropzone = document.getElementById('pf-dropzone');
  const fileInput = document.getElementById('pf-file-input') as HTMLInputElement | null;
  dropzone?.addEventListener('click', () => fileInput?.click());
  dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput?.click();
    }
  });
  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragging');
  });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragging');
    if (e.dataTransfer?.files?.length) void addFiles(e.dataTransfer.files);
  });
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) void addFiles(fileInput.files);
    fileInput.value = '';
  });

  // Before/After drag & range slider
  const stage = document.getElementById('pf-compare-stage');
  const range = document.getElementById('pf-compare-range') as HTMLInputElement | null;
  range?.addEventListener('input', () => updateCompareSliderDom(Number(range.value)));

  if (stage) {
    let dragging = false;
    const setFromPointer = (clientX: number) => {
      const box = stage.getBoundingClientRect();
      const pct = ((clientX - box.left) / Math.max(1, box.width)) * 100;
      updateCompareSliderDom(pct);
    };
    stage.addEventListener('pointerdown', (e) => {
      dragging = true;
      stage.setPointerCapture(e.pointerId);
      setFromPointer(e.clientX);
    });
    stage.addEventListener('pointermove', (e) => {
      if (dragging) setFromPointer(e.clientX);
    });
    stage.addEventListener('pointerup', () => {
      dragging = false;
    });
  }

  // Settings bindings
  document.getElementById('pf-reset-settings-btn')?.addEventListener('click', () => {
    state.settings = { ...DEFAULT_SETTINGS };
    renderApp();
    scheduleReprocessAll();
    showToast('Reset compression settings.');
  });

  document.querySelectorAll<HTMLElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = IMAGE_PRESETS.find((p) => p.id === btn.getAttribute('data-preset'));
      if (!preset) return;
      state.settings = { ...state.settings, ...preset.patch };
      renderApp();
      scheduleReprocessAll();
      showToast(`Applied "${preset.label}".`);
    });
  });

  (document.getElementById('pf-format') as HTMLSelectElement | null)?.addEventListener('change', (e) => {
    state.settings.format = (e.target as HTMLSelectElement).value as OutputImageFormat;
    renderApp();
    scheduleReprocessAll();
  });

  (document.getElementById('pf-quality') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    state.settings.quality = val / 100;
    const lbl = document.getElementById('pf-quality-val');
    if (lbl) lbl.textContent = `${val}%`;
    scheduleReprocessAll();
  });

  (document.getElementById('pf-jpeg-bg') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    state.settings.jpegBgColor = (e.target as HTMLInputElement).value;
    scheduleReprocessAll();
  });

  (document.getElementById('pf-resize-mode') as HTMLSelectElement | null)?.addEventListener('change', (e) => {
    state.settings.resizeMode = (e.target as HTMLSelectElement).value as ResizeMode;
    renderApp();
    scheduleReprocessAll();
  });

  (document.getElementById('pf-max-w') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    state.settings.maxWidth = Math.max(16, Number((e.target as HTMLInputElement).value) || 1920);
    scheduleReprocessAll();
  });

  (document.getElementById('pf-max-h') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    state.settings.maxHeight = Math.max(16, Number((e.target as HTMLInputElement).value) || 1080);
    scheduleReprocessAll();
  });

  (document.getElementById('pf-scale-pct') as HTMLInputElement | null)?.addEventListener('input', (e) => {
    state.settings.scalePercent = Number((e.target as HTMLInputElement).value) || 100;
    scheduleReprocessAll();
  });

  document.getElementById('pf-rot-ccw')?.addEventListener('click', () => {
    state.settings.rotation = (((state.settings.rotation + 270) % 360) as 0 | 90 | 180 | 270);
    renderApp();
    scheduleReprocessAll();
  });

  document.getElementById('pf-rot-cw')?.addEventListener('click', () => {
    state.settings.rotation = (((state.settings.rotation + 90) % 360) as 0 | 90 | 180 | 270);
    renderApp();
    scheduleReprocessAll();
  });

  document.getElementById('pf-flip-h')?.addEventListener('click', () => {
    state.settings.flipHorizontal = !state.settings.flipHorizontal;
    renderApp();
    scheduleReprocessAll();
  });

  // Queue row actions
  document.querySelectorAll<HTMLElement>('[data-select-item]').forEach((row) => {
    row.addEventListener('click', () => {
      state.selectedId = row.getAttribute('data-select-item');
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-dl-item]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = state.items.find((i) => i.id === btn.getAttribute('data-dl-item'));
      if (item?.result) {
        downloadBlob(item.result.blob, item.result.outputFileName);
        showToast(`Downloaded ${item.result.outputFileName}.`);
      }
    });
  });

  document.querySelectorAll<HTMLElement>('[data-del-item]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-del-item');
      const idx = state.items.findIndex((i) => i.id === id);
      if (idx >= 0) {
        revokeItemUrls(state.items[idx]);
        state.items.splice(idx, 1);
        if (state.selectedId === id) state.selectedId = state.items[0]?.id ?? null;
        renderApp();
      }
    });
  });

  document.getElementById('pf-clear-all-btn')?.addEventListener('click', () => {
    state.items.forEach(revokeItemUrls);
    state.items = [];
    state.selectedId = null;
    renderApp();
  });

  document.getElementById('pf-zip-btn')?.addEventListener('click', async () => {
    state.isZipping = true;
    renderApp();
    try {
      const zipBlob = await buildBatchZip(state.items);
      downloadBlob(zipBlob, 'pixelforge-compressed-batch.zip');
      showToast('Downloaded ZIP archive!');
    } finally {
      state.isZipping = false;
      renderApp();
    }
  });
}

// Allow pasting screenshots anywhere in PixelForge
window.addEventListener('paste', (e: ClipboardEvent) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const blobs: Blob[] = [];
  for (const item of Array.from(items)) {
    if (item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) blobs.push(f);
    }
  }
  if (blobs.length > 0) {
    e.preventDefault();
    void addFiles(blobs);
  }
});

void detectAvifEncodeSupport().then((supported) => {
  state.avifSupported = supported;
  renderApp();
});
renderApp();
