import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  BatchImageItem,
  DEFAULT_SETTINGS,
  buildBatchZip,
  buildOutputFileName,
  computeSavingsPercent,
  computeTargetDimensions,
  formatBytes,
} from './image-engine';

describe('PixelForge image engine utilities', () => {
  it('formats bytes and calculates exact compression savings percentage', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1024 * 1024 * 2.5)).toBe('2.50 MB');

    expect(computeSavingsPercent(1000, 250)).toBe(75);
    expect(computeSavingsPercent(1000, 1200)).toBe(-20);
  });

  it('computes resized dimensions accurately with aspect lock and 90-degree rotation swap', () => {
    expect(
      computeTargetDimensions(2000, 1000, {
        ...DEFAULT_SETTINGS,
        resizeMode: 'maxWidth',
        maxWidth: 1000,
      }),
    ).toEqual({ width: 1000, height: 500 });

    // Does not upscale if image is already smaller than maxWidth
    expect(
      computeTargetDimensions(800, 600, {
        ...DEFAULT_SETTINGS,
        resizeMode: 'maxWidth',
        maxWidth: 1920,
      }),
    ).toEqual({ width: 800, height: 600 });

    // 90-degree rotation swaps width and height before scaling
    expect(
      computeTargetDimensions(1600, 800, {
        ...DEFAULT_SETTINGS,
        rotation: 90,
        resizeMode: 'percent',
        scalePercent: 50,
      }),
    ).toEqual({ width: 400, height: 800 });
  });

  it('sanitizes and replaces output file extensions cleanly', () => {
    expect(buildOutputFileName('My Photo (1).png', 'image/webp')).toBe('My-Photo--1-.webp');
    expect(buildOutputFileName('banner.JPG', 'image/avif')).toBe('banner.avif');
    expect(buildOutputFileName('avatar.webp', 'image/jpeg')).toBe('avatar.jpg');
  });

  it('packages batch images into a valid ZIP archive with deduplicated filenames', async () => {
    const b1 = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' });
    const b2 = new Blob([new Uint8Array([4, 5, 6, 7])], { type: 'image/webp' });
    const items: BatchImageItem[] = [
      {
        id: '1',
        originalFile: b1,
        originalName: 'shot.png',
        originalSize: 100,
        originalUrl: '',
        originalWidth: 100,
        originalHeight: 100,
        status: 'done',
        result: {
          blob: b1,
          objectUrl: '',
          width: 100,
          height: 100,
          sizeBytes: 3,
          actualMime: 'image/webp',
          outputFileName: 'shot.webp',
          durationMs: 5,
        },
      },
      {
        id: '2',
        originalFile: b2,
        originalName: 'shot.jpg',
        originalSize: 100,
        originalUrl: '',
        originalWidth: 100,
        originalHeight: 100,
        status: 'done',
        result: {
          blob: b2,
          objectUrl: '',
          width: 100,
          height: 100,
          sizeBytes: 4,
          actualMime: 'image/webp',
          outputFileName: 'shot.webp',
          durationMs: 6,
        },
      },
    ];

    const zipBlob = await buildBatchZip(items);
    const loaded = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    expect(loaded.file('shot.webp')).not.toBeNull();
    expect(loaded.file('shot-1.webp')).not.toBeNull();
  });
});
