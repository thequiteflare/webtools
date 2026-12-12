import { describe, it, expect, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  textToMaskX,
  mergeLineRects,
  pixelateRegion,
  colorBlockRegion,
  exportMaskedPdf,
  type MaskRegion,
} from '../../../lib/pdfMasking';

function createMockCanvas(width: number, height: number) {
  const buffer = new Uint8ClampedArray(width * height * 4);
  // Fill with gradient pixel values so pixelation averaging is observable
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buffer[idx] = (x * 13) % 256;
      buffer[idx + 1] = (y * 17) % 256;
      buffer[idx + 2] = ((x + y) * 7) % 256;
      buffer[idx + 3] = 255;
    }
  }

  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];

  const ctx = {
    canvas: { width, height },
    fillStyle: '#000000',
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRectCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle });
    }),
    getImageData: vi.fn((rx: number, ry: number, rw: number, rh: number) => {
      const data = new Uint8ClampedArray(rw * rh * 4);
      for (let py = 0; py < rh; py++) {
        for (let px = 0; px < rw; px++) {
          const srcIdx = ((ry + py) * width + (rx + px)) * 4;
          const dstIdx = (py * rw + px) * 4;
          data[dstIdx] = buffer[srcIdx];
          data[dstIdx + 1] = buffer[srcIdx + 1];
          data[dstIdx + 2] = buffer[srcIdx + 2];
          data[dstIdx + 3] = buffer[srcIdx + 3];
        }
      }
      return { data, width: rw, height: rh };
    }),
    putImageData: vi.fn((imgData: { data: Uint8ClampedArray }, rx: number, ry: number, ) => {
      // Infer rw from data length / 4 / rh? We know rw from the last getImageData or compute:
      // Actually we can track rw from imgData.width if present
      const rw = (imgData as any).width;
      const rh = (imgData as any).height;
      for (let py = 0; py < rh; py++) {
        for (let px = 0; px < rw; px++) {
          const srcIdx = (py * rw + px) * 4;
          const dstIdx = ((ry + py) * width + (rx + px)) * 4;
          buffer[dstIdx] = imgData.data[srcIdx];
          buffer[dstIdx + 1] = imgData.data[srcIdx + 1];
          buffer[dstIdx + 2] = imgData.data[srcIdx + 2];
          buffer[dstIdx + 3] = imgData.data[srcIdx + 3];
        }
      }
    }),
  };

  // Minimal 1x1 PNG data URL for exportMaskedPdf
  const valid1x1PngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const canvas = {
    width,
    height,
    getContext: () => ctx,
    toDataURL: () => `data:image/png;base64,${valid1x1PngBase64}`,
  };

  return { canvas: canvas as unknown as HTMLCanvasElement, ctx, buffer, fillRectCalls };
}

describe('PDF Masking Engine', () => {
  it('converts selected text to X characters while preserving spaces', () => {
    expect(textToMaskX('123-45-6789')).toBe('XXXXXXXXXXX');
    expect(textToMaskX('John Doe')).toBe('XXXX XXX');
    expect(textToMaskX('   ')).toBe('XXXX');
  });

  it('merges fragmented rects on the same line without merging distant columns', () => {
    const rects = [
      { left: 10, top: 20, right: 50, bottom: 34, width: 40, height: 14 },
      { left: 52, top: 21, right: 90, bottom: 35, width: 38, height: 14 },
      // Far column on the same line
      { left: 300, top: 20, right: 360, bottom: 34, width: 60, height: 14 },
      // Second line
      { left: 10, top: 50, right: 80, bottom: 64, width: 70, height: 14 },
    ];

    const merged = mergeLineRects(rects);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({ left: 10, right: 90, width: 80 });
    expect(merged[1]).toMatchObject({ left: 300, right: 360, width: 60 });
    expect(merged[2]).toMatchObject({ left: 10, top: 50, right: 80 });
  });

  it('pixelates a region uniformly into blocks without altering outside pixels', () => {
    const { ctx, buffer } = createMockCanvas(20, 20);
    const outsideBefore = [buffer[0], buffer[1], buffer[2]];

    pixelateRegion(ctx as unknown as CanvasRenderingContext2D, 4, 4, 8, 8, 4);

    // Outside pixel (0,0) must remain untouched
    expect([buffer[0], buffer[1], buffer[2]]).toEqual(outsideBefore);

    // Inside first 4x4 block (4..7, 4..7), all pixels must have identical RGB values
    const refIdx = (4 * 20 + 4) * 4;
    const refRgb = [buffer[refIdx], buffer[refIdx + 1], buffer[refIdx + 2]];
    for (let y = 4; y < 8; y++) {
      for (let x = 4; x < 8; x++) {
        const idx = (y * 20 + x) * 4;
        expect([buffer[idx], buffer[idx + 1], buffer[idx + 2]]).toEqual(refRgb);
      }
    }
  });

  it('draws solid color block over the target region', () => {
    const { ctx, fillRectCalls } = createMockCanvas(100, 100);
    colorBlockRegion(ctx as unknown as CanvasRenderingContext2D, 10, 20, 30, 40, '#ff0000');

    expect(fillRectCalls).toHaveLength(1);
    expect(fillRectCalls[0]).toEqual({ x: 10, y: 20, w: 30, h: 40, fillStyle: '#ff0000' });
  });

  it('exports PDF with masked pages flattened and unmasked pages preserved', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 600]);
    doc.addPage([500, 700]);
    doc.setAuthor('Secret Author');
    const sourceBytes = await doc.save();

    const masks: MaskRegion[] = [
      {
        id: 'm1',
        pageNumber: 1,
        type: 'color',
        x: 10,
        y: 10,
        width: 30,
        height: 10,
        pixelSize: 12,
        color: '#000000',
        bgColor: '#ffffff',
        xText: '',
      },
    ];

    const renderPageToCanvas = vi.fn(async () => createMockCanvas(100, 150).canvas);

    const exported = await exportMaskedPdf(sourceBytes, masks, renderPageToCanvas, {
      flattenAllPages: false,
      stripMetadata: true,
    });

    // Only page 1 had masks, so only page 1 should be rasterized
    expect(renderPageToCanvas).toHaveBeenCalledTimes(1);
    expect(renderPageToCanvas).toHaveBeenCalledWith(1, expect.any(Number));

    const outDoc = await PDFDocument.load(exported);
    expect(outDoc.getPageCount()).toBe(2);
    expect(outDoc.getPage(0).getSize()).toEqual({ width: 400, height: 600 });
    expect(outDoc.getPage(1).getSize()).toEqual({ width: 500, height: 700 });
    expect(outDoc.getAuthor() || '').toBe('');
  });

  it('preserves PDF metadata when stripMetadata is false', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 600]);
    doc.setAuthor('Original Author');
    const sourceBytes = await doc.save();

    const renderPageToCanvas = vi.fn(async () => createMockCanvas(100, 150).canvas);

    const exported = await exportMaskedPdf(sourceBytes, [], renderPageToCanvas, {
      flattenAllPages: false,
      stripMetadata: false,
    });

    const outDoc = await PDFDocument.load(exported);
    expect(outDoc.getAuthor()).toBe('Original Author');
  });
});
