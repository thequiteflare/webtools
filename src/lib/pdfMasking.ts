import { PDFDocument } from 'pdf-lib';

export type MaskType = 'pixelate' | 'color' | 'text-x';

export interface MaskRegion {
  id: string;
  pageNumber: number; // 1-based
  type: MaskType;
  /** Percentage (0..100) from left edge of page */
  x: number;
  /** Percentage (0..100) from top edge of page */
  y: number;
  /** Percentage (0..100) of page width */
  width: number;
  /** Percentage (0..100) of page height */
  height: number;
  /** Pixel block size in reference 700px-wide canvas units (for 'pixelate') */
  pixelSize: number;
  /** Fill color hex (for 'color') */
  color: string;
  /** Background fill color hex (for 'text-x') */
  bgColor: string;
  /** Replacement text, e.g. 'XXXXX' (for 'text-x') */
  xText: string;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ExportMaskedPdfOptions {
  flattenAllPages?: boolean;
  renderScale?: number;
  stripMetadata?: boolean;
  onProgress?: (currentPage: number, totalPages: number) => void;
}

/**
 * Convert selected text into an 'X' masked string, preserving whitespace
 * so word boundaries remain natural while every visible character becomes 'X'.
 */
export function textToMaskX(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return 'XXXX';
  return trimmed.replace(/\S/g, 'X');
}

/**
 * Merge fragmented client rects on the same text line into clean bounding boxes.
 * Prevents multi-column text at the same Y coordinate from merging across large gaps.
 */
export function mergeLineRects(rects: RectLike[], lineTolerance = 6): RectLike[] {
  const valid = rects
    .filter(r => r.width > 1 && r.height > 1)
    .map(r => ({ ...r }))
    .sort((a, b) => a.top - b.top || a.left - b.left);

  if (valid.length === 0) return [];

  // Group rects into horizontal lines first so 1px vertical jitter doesn't break left-to-right order
  const lines: RectLike[][] = [];
  for (const rect of valid) {
    const currCenterY = rect.top + rect.height / 2;
    const targetLine = lines.find(line => {
      const ref = line[0];
      const refCenterY = ref.top + ref.height / 2;
      const tol = Math.max(lineTolerance, Math.min(ref.height, rect.height) * 0.5);
      return Math.abs(refCenterY - currCenterY) <= tol;
    });
    if (targetLine) {
      targetLine.push(rect);
    } else {
      lines.push([rect]);
    }
  }

  const merged: RectLike[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.left - b.left);
    for (const rect of line) {
      const prev = merged[merged.length - 1];
      const sameLine =
        prev &&
        Math.abs(prev.top + prev.height / 2 - (rect.top + rect.height / 2)) <=
          Math.max(lineTolerance, Math.min(prev.height, rect.height) * 0.5);

      if (prev && sameLine) {
        const horizontalGap = rect.left - prev.right;
        const maxGap = Math.max(prev.height, rect.height) * 2.5;
        if (horizontalGap <= maxGap && rect.right >= prev.left) {
          const left = Math.min(prev.left, rect.left);
          const top = Math.min(prev.top, rect.top);
          const right = Math.max(prev.right, rect.right);
          const bottom = Math.max(prev.bottom, rect.bottom);
          prev.left = left;
          prev.top = top;
          prev.right = right;
          prev.bottom = bottom;
          prev.width = right - left;
          prev.height = bottom - top;
          continue;
        }
      }
      merged.push(rect);
    }
  }

  return merged;
}

/**
 * Irreversibly pixelate a rectangular region on a 2D canvas context by
 * averaging RGB channels within each block.
 */
export function pixelateRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  blockSize: number
): void {
  const canvasW = ctx.canvas.width;
  const canvasH = ctx.canvas.height;

  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rw = Math.min(canvasW - rx, Math.ceil(width));
  const rh = Math.min(canvasH - ry, Math.ceil(height));

  if (rw <= 0 || rh <= 0) return;

  const step = Math.max(2, Math.round(blockSize));
  const imageData = ctx.getImageData(rx, ry, rw, rh);
  const data = imageData.data;

  for (let by = 0; by < rh; by += step) {
    const bh = Math.min(step, rh - by);
    for (let bx = 0; bx < rw; bx += step) {
      const bw = Math.min(step, rw - bx);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      const count = bw * bh;

      for (let py = 0; py < bh; py++) {
        const rowOffset = ((by + py) * rw + bx) * 4;
        for (let px = 0; px < bw; px++) {
          const idx = rowOffset + px * 4;
          rSum += data[idx];
          gSum += data[idx + 1];
          bSum += data[idx + 2];
          aSum += data[idx + 3];
        }
      }

      const avgR = Math.round(rSum / count);
      const avgG = Math.round(gSum / count);
      const avgB = Math.round(bSum / count);
      const avgA = Math.round(aSum / count);

      for (let py = 0; py < bh; py++) {
        const rowOffset = ((by + py) * rw + bx) * 4;
        for (let px = 0; px < bw; px++) {
          const idx = rowOffset + px * 4;
          data[idx] = avgR;
          data[idx + 1] = avgG;
          data[idx + 2] = avgB;
          data[idx + 3] = avgA;
        }
      }
    }
  }

  ctx.putImageData(imageData, rx, ry);
}

/**
 * Draw a solid opaque color block over a rectangular region.
 */
export function colorBlockRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string
): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, height);
  ctx.restore();
}

/**
 * Cover a region with a solid background and render 'X' characters fitted to the box.
 */
export function textReplaceXRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  options: { bgColor: string; textColor?: string; xText: string }
): void {
  if (width <= 0 || height <= 0) return;

  ctx.save();
  ctx.fillStyle = options.bgColor || '#ffffff';
  ctx.fillRect(x, y, width, height);

  const fontSize = Math.max(6, height * 0.78);
  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.fillStyle = options.textColor || '#0f172a';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  let label = options.xText?.trim() || '';
  if (!label) {
    const charWidth = Math.max(1, ctx.measureText('X').width);
    const count = Math.max(1, Math.floor((width - 2) / charWidth));
    label = 'X'.repeat(count);
  }

  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();

  ctx.fillText(label, x + width / 2, y + height / 2, Math.max(1, width - 2));
  ctx.restore();
}

/**
 * Apply all masks for a page onto its rendered canvas.
 */
export function applyMasksToCanvas(canvas: HTMLCanvasElement, masks: MaskRegion[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || masks.length === 0) return;

  const w = canvas.width;
  const h = canvas.height;

  for (const mask of masks) {
    const x = (mask.x / 100) * w;
    const y = (mask.y / 100) * h;
    const rw = (mask.width / 100) * w;
    const rh = (mask.height / 100) * h;

    if (rw <= 0 || rh <= 0) continue;

    if (mask.type === 'pixelate') {
      // Scale block size relative to a 700px reference width so export matches preview
      const scaledBlock = Math.max(2, (mask.pixelSize / 700) * w);
      pixelateRegion(ctx, x, y, rw, rh, scaledBlock);
    } else if (mask.type === 'color') {
      colorBlockRegion(ctx, x, y, rw, rh, mask.color || '#000000');
    } else if (mask.type === 'text-x') {
      textReplaceXRegion(ctx, x, y, rw, rh, {
        bgColor: mask.bgColor || '#ffffff',
        textColor: mask.color || '#0f172a',
        xText: mask.xText,
      });
    }
  }
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (blob) {
      return new Uint8Array(await blob.arrayBuffer());
    }
  }
  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Export a masked PDF where every page containing masks (or all pages if flattenAllPages=true)
 * is rasterized, masked directly on pixels, and re-embedded with zero underlying text/vector data.
 */
export async function exportMaskedPdf(
  sourceBytes: Uint8Array | ArrayBuffer,
  masks: MaskRegion[],
  renderPageToCanvas: (pageNumber: number, scale: number) => Promise<HTMLCanvasElement>,
  options: ExportMaskedPdfOptions = {}
): Promise<Uint8Array> {
  const {
    flattenAllPages = false,
    renderScale = 2.5,
    stripMetadata = true,
    onProgress,
  } = options;

  const srcDoc = await PDFDocument.load(sourceBytes);
  const outDoc = await PDFDocument.create();
  const totalPages = srcDoc.getPageCount();

  const masksByPage = new Map<number, MaskRegion[]>();
  for (const mask of masks) {
    const list = masksByPage.get(mask.pageNumber) || [];
    list.push(mask);
    masksByPage.set(mask.pageNumber, list);
  }

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const pageNumber = pageIdx + 1;
    onProgress?.(pageNumber, totalPages);

    const pageMasks = masksByPage.get(pageNumber) || [];
    const shouldFlatten = flattenAllPages || pageMasks.length > 0;

    if (!shouldFlatten) {
      const [copiedPage] = await outDoc.copyPages(srcDoc, [pageIdx]);
      outDoc.addPage(copiedPage);
      continue;
    }

    const srcPage = srcDoc.getPage(pageIdx);
    const { width: rawW, height: rawH } = srcPage.getSize();
    const rotation = srcPage.getRotation().angle % 360;
    const isRotated90or270 = rotation === 90 || rotation === 270 || rotation === -90 || rotation === -270;
    const visualW = isRotated90or270 ? rawH : rawW;
    const visualH = isRotated90or270 ? rawW : rawH;

    // Cap render scale so canvas stays within safe browser memory limits (~3600px max side)
    const maxDim = Math.max(visualW, visualH);
    const safeScale = maxDim * renderScale > 3600 ? 3600 / maxDim : renderScale;

    const canvas = await renderPageToCanvas(pageNumber, safeScale);
    applyMasksToCanvas(canvas, pageMasks);

    const pngBytes = await canvasToPngBytes(canvas);
    const embeddedImage = await outDoc.embedPng(pngBytes);

    const outPage = outDoc.addPage([visualW, visualH]);
    outPage.drawImage(embeddedImage, {
      x: 0,
      y: 0,
      width: visualW,
      height: visualH,
    });
  }

  if (stripMetadata) {
    outDoc.setTitle('');
    outDoc.setAuthor('');
    outDoc.setSubject('');
    outDoc.setKeywords([]);
    outDoc.setProducer('WebTools Local PDF Masker');
    outDoc.setCreator('');
  } else {
    const title = srcDoc.getTitle();
    const author = srcDoc.getAuthor();
    const subject = srcDoc.getSubject();
    const keywords = srcDoc.getKeywords();
    const creator = srcDoc.getCreator();
    const producer = srcDoc.getProducer();

    if (title !== undefined) outDoc.setTitle(title);
    if (author !== undefined) outDoc.setAuthor(author);
    if (subject !== undefined) outDoc.setSubject(subject);
    if (keywords !== undefined) outDoc.setKeywords([keywords]);
    if (creator !== undefined) outDoc.setCreator(creator);
    if (producer !== undefined) outDoc.setProducer(producer);
  }

  return outDoc.save();
}
