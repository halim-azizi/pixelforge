# PixelForge — Private Batch Image Compressor & Converter

A completely free, privacy-first, zero-upload batch image compressor, format converter, resizer, and EXIF metadata stripper running 100% locally in your browser.

## Features
- **Batch Format Conversion**: Convert PNG, JPG, WebP, AVIF (browser-detected), GIF, BMP, or SVG locally in one pass.
- **Interactive Before / After Split Slider**: Drag across any image to compare original vs. compressed quality pixel-for-pixel with exact size & percentage savings.
- **Resize, Rotate & Flip**: Keep original size, fit max width/height, or scale by percentage with aspect-ratio preservation, 90° rotation, horizontal flip, and JPEG backdrop fill.
- **Automatic EXIF & GPS Metadata Stripping**: Re-encoding via browser Canvas strips hidden camera and location metadata automatically.
- **Batch ZIP Export**: Download individual images or package the entire compressed batch into a single ZIP file locally via `JSZip`.

## Development & Build
```bash
npm install
npm run dev            # Local dev server (http://localhost:4203)
npm test               # Run Vitest unit suite
npm run build          # Production build -> dist/
npm run build:gh-pages # Production build for https://halim-azizi.github.io/pixelforge/
```

## License
MIT ([LICENSE](LICENSE))
