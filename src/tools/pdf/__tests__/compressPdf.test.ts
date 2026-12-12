import { describe, it, expect, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  compressPdfToTargetSize,
  losslessOptimizePdf,
  type PdfPageRenderer,
} from '../../../lib/pdfCompression';

// Minimal valid 1x1 JPEG (SOI + APP0 + DQT + SOF0 + DHT + SOS + data + EOI)
const MINIMAL_1X1_JPEG_HEADER = new Uint8Array([
  0xff, 0xd8, // SOI
  0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // APP0
  0xff, 0xdb, 0x00, 0x43, 0x00, // DQT
  8, 6, 6, 7, 6, 5, 8, 7, 7, 7, 9, 9, 8, 10, 12, 20, 13, 12, 11, 11, 12, 25, 18, 19, 15, 20, 29, 26,
  31, 30, 29, 26, 28, 28, 32, 36, 46, 39, 32, 34, 44, 35, 28, 28, 40, 55, 41, 44, 48, 49, 52, 52, 52,
  31, 39, 57, 61, 56, 50, 60, 46, 51, 52, 50,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, // SOF0 (1x1)
  0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, // DHT DC
  0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // DHT AC
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, // SOS + 1 byte
]);

function makeSizedValidJpeg(targetPayloadBytes: number): Uint8Array {
  const commentPayloadLen = Math.max(0, Math.min(60000, Math.round(targetPayloadBytes)));
  const commentTotalLen = commentPayloadLen + 2; // includes 2-byte length field
  const out = new Uint8Array(
    MINIMAL_1X1_JPEG_HEADER.length + (commentPayloadLen > 0 ? 2 + commentTotalLen : 0) + 2
  );
  let offset = 0;

  // Write SOI first
  out.set(MINIMAL_1X1_JPEG_HEADER.slice(0, 2), offset);
  offset += 2;

  // Insert a JPEG COM (0xFF 0xFE) segment to simulate varying compressed image sizes
  if (commentPayloadLen > 0) {
    out[offset++] = 0xff;
    out[offset++] = 0xfe;
    out[offset++] = (commentTotalLen >> 8) & 0xff;
    out[offset++] = commentTotalLen & 0xff;
    offset += commentPayloadLen; // zero-filled comment bytes
  }

  // Write rest of JPEG header + scan data
  out.set(MINIMAL_1X1_JPEG_HEADER.slice(2), offset);
  offset += MINIMAL_1X1_JPEG_HEADER.length - 2;

  // Write EOI
  out[offset++] = 0xff;
  out[offset++] = 0xd9;

  return out;
}

async function createSamplePdf(pageCount = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const largeJpeg = makeSizedValidJpeg(12000);
  const img = await doc.embedJpg(largeJpeg);

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([600, 800]);
    page.drawImage(img, { x: 0, y: 0, width: 600, height: 800 });
  }
  return doc.save({ useObjectStreams: false });
}

describe('PDF Target-Size Compression', () => {
  it('rejects non-positive target byte sizes', async () => {
    const pdf = await createSamplePdf(1);
    await expect(compressPdfToTargetSize(pdf, 0)).rejects.toThrow(
      'Target file size must be greater than 0 bytes.'
    );
    await expect(compressPdfToTargetSize(pdf, -500)).rejects.toThrow(
      'Target file size must be greater than 0 bytes.'
    );
  });

  it('losslessly optimizes PDF when lossless output fits under target size', async () => {
    const pdf = await createSamplePdf(1);
    const { bytes: losslessBytes, pageCount } = await losslessOptimizePdf(pdf);
    expect(pageCount).toBe(1);
    expect(losslessBytes.byteLength).toBeGreaterThan(0);

    const mockRenderer = vi.fn<PdfPageRenderer>();
    const result = await compressPdfToTargetSize(pdf, pdf.byteLength + 1024, {
      preserveTextIfFits: true,
      renderPages: mockRenderer,
    });

    expect(result.metTarget).toBe(true);
    expect(result.method).toBe('lossless');
    expect(result.compressedSize).toBeLessThanOrEqual(pdf.byteLength + 1024);
    expect(mockRenderer).not.toHaveBeenCalled();
  });

  it('uses binary search over quality and scale to meet a tighter target size', async () => {
    const pdf = await createSamplePdf(2);
    const targetBytes = 6000;

    const mockRenderer: PdfPageRenderer = vi.fn(async (_bytes, scale, onPageProgress) => {
      const total = 2;
      return [1, 2].map(pageNum => {
        onPageProgress?.(pageNum, total);
        return {
          widthPt: 600,
          heightPt: 800,
          encodeJpeg: async (quality: number) => {
            // Simulate JPEG size proportional to scale^2 and quality
            const simulatedBytes = Math.round(scale * scale * quality * 5000);
            return makeSizedValidJpeg(simulatedBytes);
          },
        };
      });
    });

    const progressStages: string[] = [];
    const result = await compressPdfToTargetSize(pdf, targetBytes, {
      preserveTextIfFits: true,
      renderPages: mockRenderer,
      onProgress: p => progressStages.push(p.stage),
    });

    expect(result.metTarget).toBe(true);
    expect(result.method).toBe('rasterized');
    expect(result.compressedSize).toBeLessThanOrEqual(targetBytes);
    expect(result.pageCount).toBe(2);
    expect(mockRenderer).toHaveBeenCalled();
    expect(progressStages).toContain('lossless');
    expect(progressStages).toContain('rendering');
    expect(progressStages).toContain('optimizing');

    // Output must be a valid PDF with the same page count
    const reloaded = await PDFDocument.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it('returns smallest achievable size when target is smaller than minimum possible', async () => {
    const pdf = await createSamplePdf(1);
    const impossiblySmallTarget = 200; // Smaller than PDF header + 1 page overhead

    const mockRenderer: PdfPageRenderer = vi.fn(async () => [
      {
        widthPt: 600,
        heightPt: 800,
        encodeJpeg: async (quality: number) => makeSizedValidJpeg(Math.round(quality * 2000)),
      },
    ]);

    const result = await compressPdfToTargetSize(pdf, impossiblySmallTarget, {
      preserveTextIfFits: true,
      renderPages: mockRenderer,
    });

    expect(result.metTarget).toBe(false);
    expect(result.compressedSize).toBeLessThan(result.originalSize);
    expect(result.bytes.byteLength).toBe(result.compressedSize);
  });
});
