import JSZip from 'jszip';

export type OutputImageFormat = 'image/webp' | 'image/jpeg' | 'image/png' | 'image/avif';
export type ResizeMode = 'none' | 'maxWidth' | 'maxHeight' | 'percent';

export interface CompressionSettings {
  format: OutputImageFormat;
  quality: number; // 0.1 .. 1.0
  resizeMode: ResizeMode;
  maxWidth: number;
  maxHeight: number;
  scalePercent: number;
  rotation: 0 | 90 | 180 | 270;
  flipHorizontal: boolean;
  jpegBgColor: string;
}

export const DEFAULT_SETTINGS: CompressionSettings = {
  format: 'image/webp',
  quality: 0.82,
  resizeMode: 'none',
  maxWidth: 1920,
  maxHeight: 1080,
  scalePercent: 100,
  rotation: 0,
  flipHorizontal: false,
  jpegBgColor: '#ffffff',
};

export interface ImagePreset {
  id: string;
  label: string;
  patch: Partial<CompressionSettings>;
}

export const IMAGE_PRESETS: ImagePreset[] = [
  {
    id: 'web',
    label: 'Web Optimal (WebP 82%)',
    patch: { format: 'image/webp', quality: 0.82, resizeMode: 'none' },
  },
  {
    id: 'max',
    label: 'Tiny Size (WebP 62%)',
    patch: { format: 'image/webp', quality: 0.62, resizeMode: 'maxWidth', maxWidth: 1600 },
  },
  {
    id: 'social',
    label: 'Social HD (1920px JPG)',
    patch: { format: 'image/jpeg', quality: 0.85, resizeMode: 'maxWidth', maxWidth: 1920 },
  },
  {
    id: 'thumb',
    label: 'Thumbnail (512px WebP)',
    patch: { format: 'image/webp', quality: 0.8, resizeMode: 'maxWidth', maxWidth: 512 },
  },
  {
    id: 'lossless',
    label: 'Lossless PNG (Strip EXIF)',
    patch: { format: 'image/png', quality: 1, resizeMode: 'none' },
  },
];

export interface ProcessedImageResult {
  blob: Blob;
  objectUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  actualMime: string;
  outputFileName: string;
  durationMs: number;
}

export interface BatchImageItem {
  id: string;
  originalFile: Blob;
  originalName: string;
  originalSize: number;
  originalUrl: string;
  originalWidth: number;
  originalHeight: number;
  status: 'processing' | 'done' | 'error';
  error?: string;
  result?: ProcessedImageResult;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function computeSavingsPercent(originalBytes: number, compressedBytes: number): number {
  if (originalBytes <= 0) return 0;
  return Math.round(((originalBytes - compressedBytes) / originalBytes) * 1000) / 10;
}

export function formatExtension(mime: string): string {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/avif') return 'avif';
  return 'png';
}

export function buildOutputFileName(originalName: string, mime: string): string {
  const base = originalName.replace(/\.[^.]+$/, '') || 'image';
  const safeBase = base.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64);
  return `${safeBase}.${formatExtension(mime)}`;
}

/**
 * Computes exact output width & height preserving aspect ratio and accounting for 90/270° rotation.
 */
export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  settings: CompressionSettings,
): { width: number; height: number } {
  const swapped = settings.rotation === 90 || settings.rotation === 270;
  let w = swapped ? srcHeight : srcWidth;
  let h = swapped ? srcWidth : srcHeight;

  if (settings.resizeMode === 'maxWidth' && settings.maxWidth > 0 && w > settings.maxWidth) {
    const scale = settings.maxWidth / w;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  } else if (settings.resizeMode === 'maxHeight' && settings.maxHeight > 0 && h > settings.maxHeight) {
    const scale = settings.maxHeight / h;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  } else if (settings.resizeMode === 'percent') {
    const pct = Math.max(5, Math.min(200, settings.scalePercent)) / 100;
    w = Math.round(w * pct);
    h = Math.round(h * pct);
  }

  return { width: Math.max(1, w), height: Math.max(1, h) };
}

let cachedAvifSupport: boolean | null = null;

export async function detectAvifEncodeSupport(): Promise<boolean> {
  if (cachedAvifSupport !== null) return cachedAvifSupport;
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/avif', 0.8),
    );
    cachedAvifSupport = Boolean(blob && blob.type === 'image/avif');
  } catch {
    cachedAvifSupport = false;
  }
  return cachedAvifSupport;
}

export async function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unable to decode image file.'));
    img.src = url;
  });
}

/**
 * Re-encodes, resizes, rotates/flips, and strips all EXIF/GPS metadata from a local image via Canvas.
 */
export async function processImageLocally(
  originalUrl: string,
  originalName: string,
  srcWidth: number,
  srcHeight: number,
  settings: CompressionSettings,
): Promise<ProcessedImageResult> {
  const start = performance.now();
  const img = await loadImageElement(originalUrl);
  const { width, height } = computeTargetDimensions(srcWidth, srcHeight, settings);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // JPEG does not support alpha transparency -> paint chosen backdrop color
  if (settings.format === 'image/jpeg') {
    ctx.fillStyle = settings.jpegBgColor || '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  ctx.save();
  ctx.translate(width / 2, height / 2);
  if (settings.rotation !== 0) {
    ctx.rotate((settings.rotation * Math.PI) / 180);
  }
  if (settings.flipHorizontal) {
    ctx.scale(-1, 1);
  }
  const swapped = settings.rotation === 90 || settings.rotation === 270;
  const drawW = swapped ? height : width;
  const drawH = swapped ? width : height;
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  const quality = settings.format === 'image/png' ? undefined : Math.max(0.1, Math.min(1, settings.quality));
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, settings.format, quality),
  );
  if (!blob) throw new Error('Browser failed to encode this image format.');

  const actualMime = blob.type || settings.format;
  const objectUrl = URL.createObjectURL(blob);
  const durationMs = Math.max(1, Math.round(performance.now() - start));

  return {
    blob,
    objectUrl,
    width,
    height,
    sizeBytes: blob.size,
    actualMime,
    outputFileName: buildOutputFileName(originalName, actualMime),
    durationMs,
  };
}

/**
 * Packages all processed batch images into a single downloadable ZIP archive locally.
 */
export async function buildBatchZip(items: BatchImageItem[]): Promise<Blob> {
  const zip = new JSZip();
  const usedNames = new Map<string, number>();

  for (const item of items) {
    if (item.status !== 'done' || !item.result) continue;
    let name = item.result.outputFileName;
    const count = usedNames.get(name) ?? 0;
    if (count > 0) {
      const dot = name.lastIndexOf('.');
      name = dot > 0 ? `${name.slice(0, dot)}-${count}${name.slice(dot)}` : `${name}-${count}`;
    }
    usedNames.set(item.result.outputFileName, count + 1);
    zip.file(name, item.result.blob);
  }

  return zip.generateAsync({ type: 'blob' });
}

/**
 * Generates a rich photographic-style high-resolution PNG locally in Canvas so visitors
 * can test compression and the before/after slider in 1 click without uploading a file.
 */
export async function createSampleDemoImage(): Promise<{ blob: Blob; name: string }> {
  const w = 1600;
  const h = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  // Sunset mountain landscape with rich gradients, clouds, and fine grain texture
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.72);
  sky.addColorStop(0, '#0f172a');
  sky.addColorStop(0.35, '#1e3a8a');
  sky.addColorStop(0.7, '#c2410c');
  sky.addColorStop(1, '#fbbf24');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Sun glow
  const sun = ctx.createRadialGradient(w * 0.68, h * 0.52, 16, w * 0.68, h * 0.52, 260);
  sun.addColorStop(0, 'rgba(255, 251, 235, 1)');
  sun.addColorStop(0.28, 'rgba(253, 224, 71, 0.85)');
  sun.addColorStop(1, 'rgba(251, 146, 60, 0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);

  // Layered mountains
  const drawRange = (baseY: number, amp: number, freq: number, color: string) => {
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 12) {
      const y =
        baseY +
        Math.sin(x * freq) * amp +
        Math.cos(x * freq * 2.3) * (amp * 0.42) +
        Math.sin(x * freq * 5.7) * (amp * 0.14);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  drawRange(h * 0.62, 95, 0.0045, '#312e81');
  drawRange(h * 0.71, 78, 0.0062, '#1e1b4b');
  drawRange(h * 0.82, 52, 0.009, '#0f172a');

  // Subtle geometric stars & crisp fine detail text for sharpness inspection
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  for (let i = 0; i < 160; i++) {
    const sx = ((i * 397) % w);
    const sy = ((i * 193) % (h * 0.42));
    const sr = (i % 3 === 0 ? 2 : 1.1);
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = '700 44px system-ui, sans-serif';
  ctx.fillText('PIXELFORGE SAMPLE · 1600×1000 PNG', 64, 920);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not generate sample PNG.');
  return { blob, name: 'sunset-landscape-sample.png' };
}
