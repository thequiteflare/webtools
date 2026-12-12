import { PDFDocument } from 'pdf-lib';
import { pdfjsLib } from './pdfUtils';

export interface PdfCompressionProgress {
  stage: 'lossless' | 'rendering' | 'optimizing';
  pass: number;
  totalPasses: number;
  currentPage?: number;
  totalPages?: number;
}

export interface PdfCompressionResult {
  bytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  metTarget: boolean;
  method: 'lossless' | 'rasterized';
  quality: number;
  scale: number;
  pageCount: number;
}

export interface RenderedPdfPage {
  widthPt: number;
  heightPt: number;
  encodeJpeg: (quality: number) => Promise<Uint8Array>;
}

export type PdfPageRenderer = (
  pdfBytes: Uint8Array,
  scale: number,
  onPageProgress?: (currentPage: number, totalPages: number) => void
) => Promise<RenderedPdfPage[]>;

export interface CompressPdfOptions {
  preserveTextIfFits?: boolean;
  onProgress?: (progress: PdfCompressionProgress) => void;
  renderPages?: PdfPageRenderer;
}

const DEFAULT_SCALES = [1.5, 1.15, 0.85, 0.6, 0.4];
const MIN_QUALITY = 0.15;
const MAX_QUALITY = 0.92;
const QUALITY_ITERATIONS = 5;

/**
 * Losslessly re-saves a PDF into a fresh document with object streams enabled,
 * which strips unused objects and incremental updates while preserving selectable text.
 */
export async function losslessOptimizePdf(pdfBytes: Uint8Array): Promise<{
  bytes: Uint8Array;
  pageCount: number;
}> {
  const sourceDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pageCount = sourceDoc.getPageCount();
  const optimizedDoc = await PDFDocument.create();

  const copiedPages = await optimizedDoc.copyPages(sourceDoc, sourceDoc.getPageIndices());
  copiedPages.forEach(page => optimizedDoc.addPage(page));

  const bytes = await optimizedDoc.save({ useObjectStreams: true });
  return { bytes, pageCount };
}

/**
 * Default browser page renderer using pdfjs-dist and HTML5 Canvas.
 */
export const renderPdfPagesWithPdfJs: PdfPageRenderer = async (
  pdfBytes,
  scale,
  onPageProgress
) => {
  // Pass a copy of the buffer because pdfjs transfers/detaches the underlying ArrayBuffer to the worker
  const dataCopy = pdfBytes.slice();
  const loadingTask = pdfjsLib.getDocument({ data: dataCopy });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;
  const renderedPages: RenderedPdfPage[] = [];

  try {
    for (let i = 1; i <= totalPages; i++) {
      onPageProgress?.(i, totalPages);
      const page = await pdfDoc.getPage(i);
      const baseViewport = page.getViewport({ scale: 1 });
      const renderViewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(renderViewport.width));
      canvas.height = Math.max(1, Math.round(renderViewport.height));

      const context = canvas.getContext('2d', { alpha: false });
      if (!context) {
        throw new Error('Canvas 2D context is not available');
      }

      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: context,
        viewport: renderViewport,
      }).promise;

      renderedPages.push({
        widthPt: baseViewport.width,
        heightPt: baseViewport.height,
        encodeJpeg: (quality: number) =>
          new Promise<Uint8Array>((resolve, reject) => {
            canvas.toBlob(
              async blob => {
                if (!blob) {
                  reject(new Error(`Failed to encode page ${i} as JPEG`));
                  return;
                }
                resolve(new Uint8Array(await blob.arrayBuffer()));
              },
              'image/jpeg',
              quality
            );
          }),
      });
    }
  } finally {
    await loadingTask.destroy();
  }

  return renderedPages;
};

async function buildPdfFromRenderedPages(
  pages: RenderedPdfPage[],
  quality: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();

  for (const pageData of pages) {
    const jpegBytes = await pageData.encodeJpeg(quality);
    const embeddedImage = await doc.embedJpg(jpegBytes);
    const page = doc.addPage([pageData.widthPt, pageData.heightPt]);
    page.drawImage(embeddedImage, {
      x: 0,
      y: 0,
      width: pageData.widthPt,
      height: pageData.heightPt,
    });
  }

  return doc.save({ useObjectStreams: true });
}

/**
 * Compress a PDF to fit under a target byte size.
 * First attempts lossless structural optimization (preserving selectable text);
 * if still above targetBytes, rasterizes pages and binary-searches JPEG quality
 * and render scale to meet the target size.
 */
export async function compressPdfToTargetSize(
  input: ArrayBuffer | Uint8Array,
  targetBytes: number,
  options: CompressPdfOptions = {}
): Promise<PdfCompressionResult> {
  if (!Number.isFinite(targetBytes) || targetBytes <= 0) {
    throw new Error('Target file size must be greater than 0 bytes.');
  }

  const {
    preserveTextIfFits = true,
    onProgress,
    renderPages = renderPdfPagesWithPdfJs,
  } = options;

  const inputBytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const originalSize = inputBytes.byteLength;
  const totalPasses = DEFAULT_SCALES.length;

  let smallestBytes = inputBytes;
  let pageCount = 0;

  if (preserveTextIfFits) {
    onProgress?.({ stage: 'lossless', pass: 0, totalPasses });
    const lossless = await losslessOptimizePdf(inputBytes);
    pageCount = lossless.pageCount;

    if (lossless.bytes.byteLength < smallestBytes.byteLength) {
      smallestBytes = lossless.bytes;
    }

    if (smallestBytes.byteLength <= targetBytes) {
      return {
        bytes: smallestBytes,
        originalSize,
        compressedSize: smallestBytes.byteLength,
        metTarget: true,
        method: 'lossless',
        quality: 100,
        scale: 1,
        pageCount,
      };
    }
  }

  let bestMethod: 'lossless' | 'rasterized' = 'lossless';
  let bestQuality = 100;
  let bestScale = 1;

  for (let passIdx = 0; passIdx < DEFAULT_SCALES.length; passIdx++) {
    const scale = DEFAULT_SCALES[passIdx];
    const passNumber = passIdx + 1;

    const renderedPages = await renderPages(inputBytes, scale, (currentPage, totalPages) => {
      pageCount = totalPages;
      onProgress?.({
        stage: 'rendering',
        pass: passNumber,
        totalPasses,
        currentPage,
        totalPages,
      });
    });

    if (renderedPages.length === 0) {
      break;
    }
    pageCount = renderedPages.length;

    let low = MIN_QUALITY;
    let high = MAX_QUALITY;
    let passBestBytes: Uint8Array | null = null;
    let passBestQuality = MIN_QUALITY;

    onProgress?.({
      stage: 'optimizing',
      pass: passNumber,
      totalPasses,
      totalPages: pageCount,
    });

    for (let iter = 0; iter < QUALITY_ITERATIONS; iter++) {
      const q = (low + high) / 2;
      const candidate = await buildPdfFromRenderedPages(renderedPages, q);

      if (candidate.byteLength < smallestBytes.byteLength) {
        smallestBytes = candidate;
        bestMethod = 'rasterized';
        bestQuality = Math.round(q * 100);
        bestScale = scale;
      }

      if (candidate.byteLength <= targetBytes) {
        passBestBytes = candidate;
        passBestQuality = q;
        low = q + 0.04;
      } else {
        high = q - 0.04;
      }
    }

    if (passBestBytes && passBestBytes.byteLength <= targetBytes) {
      return {
        bytes: passBestBytes,
        originalSize,
        compressedSize: passBestBytes.byteLength,
        metTarget: true,
        method: 'rasterized',
        quality: Math.round(passBestQuality * 100),
        scale,
        pageCount,
      };
    }
  }

  return {
    bytes: smallestBytes,
    originalSize,
    compressedSize: smallestBytes.byteLength,
    metTarget: smallestBytes.byteLength <= targetBytes,
    method: bestMethod,
    quality: bestQuality,
    scale: bestScale,
    pageCount,
  };
}
