import { PDFDocument, PDFName } from 'pdf-lib';
import JSZip from 'jszip';

export type SupportedFormat =
  | 'pdf'
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'svg'
  | 'office'
  | 'odf'
  | 'image-other'
  | 'unsupported';

export interface MetadataEntry {
  key: string;
  value: string;
  category: 'Document' | 'EXIF / Camera' | 'XMP / IPTC' | 'Software / Chunk' | 'Comment';
}

export interface MetadataInspectionResult {
  format: SupportedFormat;
  formatLabel: string;
  supported: boolean;
  lossless: boolean;
  entries: MetadataEntry[];
}

export interface StripMetadataResult {
  cleanedBytes: Uint8Array;
  outputMimeType: string;
  removedCount: number;
  method: 'lossless' | 're-encode';
}

export type CanvasReencodeFn = (
  bytes: Uint8Array,
  mimeType: string
) => Promise<{ bytes: Uint8Array; mimeType: string }>;

const textDecoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function detectFileFormat(
  fileName: string,
  mimeType: string,
  bytes: Uint8Array
): { format: SupportedFormat; formatLabel: string; outputMimeType: string } {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  // Check magic bytes first
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return { format: 'pdf', formatLabel: 'PDF Document', outputMimeType: 'application/pdf' };
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'jpeg', formatLabel: 'JPEG Image', outputMimeType: 'image/jpeg' };
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { format: 'png', formatLabel: 'PNG Image', outputMimeType: 'image/png' };
  }

  if (
    bytes.length >= 12 &&
    textDecoder.decode(bytes.slice(0, 4)) === 'RIFF' &&
    textDecoder.decode(bytes.slice(8, 12)) === 'WEBP'
  ) {
    return { format: 'webp', formatLabel: 'WebP Image', outputMimeType: 'image/webp' };
  }

  if (ext === 'svg' || mimeType === 'image/svg+xml') {
    return { format: 'svg', formatLabel: 'SVG Vector', outputMimeType: 'image/svg+xml' };
  }

  if (['docx', 'xlsx', 'pptx'].includes(ext)) {
    const mimeMap: Record<string, string> = {
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
    return { format: 'office', formatLabel: `${ext.toUpperCase()} Document`, outputMimeType: mimeMap[ext] };
  }

  if (['odt', 'ods', 'odp'].includes(ext)) {
    const mimeMap: Record<string, string> = {
      odt: 'application/vnd.oasis.opendocument.text',
      ods: 'application/vnd.oasis.opendocument.spreadsheet',
      odp: 'application/vnd.oasis.opendocument.presentation',
    };
    return { format: 'odf', formatLabel: `${ext.toUpperCase()} Document`, outputMimeType: mimeMap[ext] };
  }

  if (['gif', 'bmp', 'avif', 'ico'].includes(ext) || mimeType.startsWith('image/')) {
    return {
      format: 'image-other',
      formatLabel: `${ext ? ext.toUpperCase() : 'Image'} File`,
      outputMimeType: mimeType || 'image/png',
    };
  }

  return {
    format: 'unsupported',
    formatLabel: ext ? `${ext.toUpperCase()} File` : 'Unknown File',
    outputMimeType: mimeType || 'application/octet-stream',
  };
}

// ---------------- PDF ----------------

async function inspectPdfMetadata(bytes: Uint8Array): Promise<MetadataEntry[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const entries: MetadataEntry[] = [];

  const fields: Array<[string, string | undefined]> = [
    ['Title', doc.getTitle()],
    ['Author', doc.getAuthor()],
    ['Subject', doc.getSubject()],
    ['Keywords', doc.getKeywords()],
    ['Creator', doc.getCreator()],
    ['Producer', doc.getProducer()],
  ];

  for (const [key, val] of fields) {
    if (val && val.trim()) {
      entries.push({ key, value: val.trim(), category: 'Document' });
    }
  }

  const creationDate = doc.getCreationDate();
  if (creationDate) {
    entries.push({ key: 'Creation Date', value: creationDate.toISOString(), category: 'Document' });
  }
  const modDate = doc.getModificationDate();
  if (modDate) {
    entries.push({ key: 'Modification Date', value: modDate.toISOString(), category: 'Document' });
  }

  if (doc.catalog.has(PDFName.of('Metadata'))) {
    entries.push({ key: 'XMP Metadata Stream', value: 'Embedded XML packet', category: 'XMP / IPTC' });
  }

  return entries;
}

/**
 * Clear all standard Info dictionary fields and XMP Metadata stream from a PDFDocument.
 */
export function clearPdfMetadata(doc: PDFDocument): void {
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setCreator('');
  doc.setProducer('');

  // Remove Info dictionary and XMP Metadata stream if present
  doc.context.trailerInfo.Info = undefined as any;
  if (doc.catalog.has(PDFName.of('Metadata'))) {
    doc.catalog.delete(PDFName.of('Metadata'));
  }
}

/**
 * Copy standard metadata fields from one PDFDocument to another.
 */
export function copyPdfMetadata(srcDoc: PDFDocument, destDoc: PDFDocument): void {
  const title = srcDoc.getTitle();
  const author = srcDoc.getAuthor();
  const subject = srcDoc.getSubject();
  const keywords = srcDoc.getKeywords();
  const creator = srcDoc.getCreator();
  const producer = srcDoc.getProducer();

  if (title !== undefined) destDoc.setTitle(title);
  if (author !== undefined) destDoc.setAuthor(author);
  if (subject !== undefined) destDoc.setSubject(subject);
  if (keywords !== undefined) destDoc.setKeywords([keywords]);
  if (creator !== undefined) destDoc.setCreator(creator);
  if (producer !== undefined) destDoc.setProducer(producer);
}

async function stripPdfMetadata(bytes: Uint8Array): Promise<{ cleaned: Uint8Array; removedCount: number }> {
  const before = await inspectPdfMetadata(bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });

  clearPdfMetadata(doc);

  const cleaned = await doc.save();
  return { cleaned, removedCount: before.length };
}

// ---------------- JPEG ----------------

const JPEG_STRIP_MARKERS = new Set([
  0xe1, // APP1: EXIF, XMP
  0xed, // APP13: IPTC / Photoshop IRB
  0xfe, // COM: Comment
]);

function inspectJpegMetadata(bytes: Uint8Array): MetadataEntry[] {
  const entries: MetadataEntry[] = [];
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return entries;

  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    // Skip padding 0xFF bytes
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset++;

    // SOS (0xDA) or EOI (0xD9) marks start of entropy-coded scan data / end
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 1 >= bytes.length) break;
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > bytes.length) break;

    const payload = bytes.slice(offset + 2, offset + segLen);
    if (marker === 0xe1) {
      const header = textDecoder.decode(payload.slice(0, Math.min(29, payload.length)));
      if (header.startsWith('Exif')) {
        entries.push({
          key: 'EXIF Segment (APP1)',
          value: `${segLen} bytes (camera, GPS, timestamps, device info)`,
          category: 'EXIF / Camera',
        });
      } else if (header.includes('ns.adobe.com/xap')) {
        entries.push({
          key: 'XMP Packet (APP1)',
          value: `${segLen} bytes (editing history, author, tags)`,
          category: 'XMP / IPTC',
        });
      } else {
        entries.push({
          key: 'APP1 Metadata',
          value: `${segLen} bytes`,
          category: 'EXIF / Camera',
        });
      }
    } else if (marker === 0xed) {
      entries.push({
        key: 'IPTC / Photoshop (APP13)',
        value: `${segLen} bytes (copyright, caption, creator)`,
        category: 'XMP / IPTC',
      });
    } else if (marker === 0xfe) {
      const comment = textDecoder.decode(payload).replace(/\0/g, '').trim();
      entries.push({
        key: 'JPEG Comment (COM)',
        value: comment ? comment.slice(0, 120) : `${segLen} bytes`,
        category: 'Comment',
      });
    }

    offset += segLen;
  }

  return entries;
}

function stripJpegMetadata(bytes: Uint8Array): { cleaned: Uint8Array; removedCount: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { cleaned: bytes, removedCount: 0 };
  }

  const chunks: Uint8Array[] = [bytes.slice(0, 2)]; // SOI
  let offset = 2;
  let removedCount = 0;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      chunks.push(bytes.slice(offset));
      break;
    }

    const markerStart = offset;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) {
      chunks.push(bytes.slice(markerStart));
      break;
    }

    const marker = bytes[offset];
    offset++;

    // SOS or EOI: copy rest of file verbatim
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(bytes.slice(markerStart));
      break;
    }

    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(bytes.slice(markerStart, offset));
      continue;
    }

    if (offset + 1 >= bytes.length) {
      chunks.push(bytes.slice(markerStart));
      break;
    }

    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > bytes.length) {
      chunks.push(bytes.slice(markerStart));
      break;
    }

    const segEnd = offset + segLen;
    if (JPEG_STRIP_MARKERS.has(marker)) {
      removedCount++;
    } else {
      chunks.push(bytes.slice(markerStart, segEnd));
    }

    offset = segEnd;
  }

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const cleaned = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    cleaned.set(c, pos);
    pos += c.length;
  }

  return { cleaned, removedCount };
}

// ---------------- PNG ----------------

const PNG_STRIP_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function inspectPngMetadata(bytes: Uint8Array): MetadataEntry[] {
  const entries: MetadataEntry[] = [];
  if (bytes.length < 8) return entries;

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = textDecoder.decode(bytes.slice(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (PNG_STRIP_CHUNKS.has(type)) {
      const data = bytes.slice(dataStart, dataEnd);
      if (type === 'tEXt') {
        const nullIdx = data.indexOf(0);
        const key = nullIdx >= 0 ? textDecoder.decode(data.slice(0, nullIdx)) : 'Text';
        const val = nullIdx >= 0 ? textDecoder.decode(data.slice(nullIdx + 1)) : textDecoder.decode(data);
        entries.push({
          key: `PNG tEXt: ${key}`,
          value: val.slice(0, 120) || '(empty)',
          category: 'Software / Chunk',
        });
      } else {
        entries.push({
          key: `PNG ${type} Chunk`,
          value: `${length} bytes`,
          category: type === 'eXIf' ? 'EXIF / Camera' : 'Software / Chunk',
        });
      }
    }

    offset = dataEnd + 4; // skip CRC
    if (type === 'IEND') break;
  }

  return entries;
}

function stripPngMetadata(bytes: Uint8Array): { cleaned: Uint8Array; removedCount: number } {
  if (bytes.length < 8) return { cleaned: bytes, removedCount: 0 };

  const parts: Uint8Array[] = [bytes.slice(0, 8)];
  let offset = 8;
  let removedCount = 0;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = textDecoder.decode(bytes.slice(offset + 4, offset + 8));
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > bytes.length) break;

    if (PNG_STRIP_CHUNKS.has(type)) {
      removedCount++;
    } else {
      parts.push(bytes.slice(offset, chunkEnd));
    }

    offset = chunkEnd;
    if (type === 'IEND') break;
  }

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const cleaned = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    cleaned.set(p, pos);
    pos += p.length;
  }

  return { cleaned, removedCount };
}

// ---------------- WebP ----------------

const WEBP_STRIP_CHUNKS = new Set(['EXIF', 'XMP ']);

function inspectWebpMetadata(bytes: Uint8Array): MetadataEntry[] {
  const entries: MetadataEntry[] = [];
  if (bytes.length < 12) return entries;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourCC = textDecoder.decode(bytes.slice(offset, offset + 4));
    const chunkSize = readUint32LE(bytes, offset + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = offset + 8 + paddedSize;
    if (offset + 8 + chunkSize > bytes.length) break;

    if (fourCC === 'EXIF') {
      entries.push({
        key: 'WebP EXIF Chunk',
        value: `${chunkSize} bytes`,
        category: 'EXIF / Camera',
      });
    } else if (fourCC === 'XMP ') {
      entries.push({
        key: 'WebP XMP Chunk',
        value: `${chunkSize} bytes`,
        category: 'XMP / IPTC',
      });
    }

    offset = nextOffset;
  }

  return entries;
}

function stripWebpMetadata(bytes: Uint8Array): { cleaned: Uint8Array; removedCount: number } {
  if (bytes.length < 12) return { cleaned: bytes, removedCount: 0 };

  const chunks: Uint8Array[] = [];
  let offset = 12;
  let removedCount = 0;

  while (offset + 8 <= bytes.length) {
    const fourCC = textDecoder.decode(bytes.slice(offset, offset + 4));
    const chunkSize = readUint32LE(bytes, offset + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const chunkEnd = Math.min(bytes.length, offset + 8 + paddedSize);

    if (WEBP_STRIP_CHUNKS.has(fourCC)) {
      removedCount++;
    } else {
      const chunkCopy = bytes.slice(offset, chunkEnd);
      // Clear EXIF (0x08) and XMP (0x04) feature flags in VP8X header if present
      if (fourCC === 'VP8X' && chunkCopy.length >= 12) {
        chunkCopy[8] = chunkCopy[8] & ~(0x08 | 0x04);
      }
      chunks.push(chunkCopy);
    }

    offset = offset + 8 + paddedSize;
  }

  const payloadLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const cleaned = new Uint8Array(12 + payloadLen);
  cleaned.set(bytes.slice(0, 12), 0);
  writeUint32LE(cleaned, 4, 4 + payloadLen);

  let pos = 12;
  for (const c of chunks) {
    cleaned.set(c, pos);
    pos += c.length;
  }

  return { cleaned, removedCount };
}

// ---------------- SVG ----------------

function inspectSvgMetadata(bytes: Uint8Array): MetadataEntry[] {
  const svg = textDecoder.decode(bytes);
  const entries: MetadataEntry[] = [];

  if (/<metadata[\s>]/i.test(svg)) {
    entries.push({ key: '<metadata> Element', value: 'Embedded RDF/XML metadata', category: 'XMP / IPTC' });
  }
  if (/<!--[\s\S]*?-->/.test(svg)) {
    entries.push({ key: 'XML Comments', value: 'Editor/generator comments', category: 'Comment' });
  }
  if (/\b(inkscape|sodipodi):[a-z-]+=/i.test(svg)) {
    entries.push({ key: 'Editor Attributes', value: 'Inkscape/Sodipodi metadata', category: 'Software / Chunk' });
  }

  return entries;
}

function stripSvgMetadata(bytes: Uint8Array): { cleaned: Uint8Array; removedCount: number } {
  const original = textDecoder.decode(bytes);
  let removedCount = 0;

  let cleanedSvg = original.replace(/<metadata[\s\S]*?<\/metadata>/gi, () => {
    removedCount++;
    return '';
  });
  cleanedSvg = cleanedSvg.replace(/<!--[\s\S]*?-->/g, () => {
    removedCount++;
    return '';
  });
  cleanedSvg = cleanedSvg.replace(/\s+(?:inkscape|sodipodi):[a-z0-9_-]+="[^"]*"/gi, () => {
    removedCount++;
    return '';
  });

  return { cleaned: textEncoder.encode(cleanedSvg), removedCount };
}

// ---------------- Office / ODF (ZIP) ----------------

const OFFICE_CORE_TAGS = [
  'dc:title',
  'dc:subject',
  'dc:creator',
  'cp:keywords',
  'dc:description',
  'cp:lastModifiedBy',
  'cp:revision',
  'dcterms:created',
  'dcterms:modified',
];

const OFFICE_APP_TAGS = ['Application', 'Company', 'Manager', 'AppVersion', 'Template'];

const ODF_META_TAGS = [
  'dc:title',
  'dc:subject',
  'dc:creator',
  'meta:initial-creator',
  'meta:keyword',
  'dc:description',
  'meta:generator',
  'meta:creation-date',
  'dc:date',
];

function extractXmlTagValues(xml: string, tags: string[], category: MetadataEntry['category']): MetadataEntry[] {
  const entries: MetadataEntry[] = [];
  for (const tag of tags) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i');
    const match = xml.match(regex);
    if (match && match[1].trim()) {
      entries.push({ key: tag, value: match[1].trim(), category });
    }
  }
  return entries;
}

function clearXmlTags(xml: string, tags: string[]): { xml: string; count: number } {
  let count = 0;
  let result = xml;
  for (const tag of tags) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(<${escaped}(?:\\s[^>]*)?>)([\\s\\S]*?)(</${escaped}>)`, 'gi');
    result = result.replace(regex, (_full, open, inner, close) => {
      if (inner.trim()) count++;
      return `${open}${close}`;
    });
  }
  return { xml: result, count };
}

async function inspectOfficeMetadata(bytes: Uint8Array, isOdf: boolean): Promise<MetadataEntry[]> {
  const zip = await JSZip.loadAsync(bytes);
  const entries: MetadataEntry[] = [];

  if (isOdf) {
    const metaXml = await zip.file('meta.xml')?.async('string');
    if (metaXml) {
      entries.push(...extractXmlTagValues(metaXml, ODF_META_TAGS, 'Document'));
    }
  } else {
    const coreXml = await zip.file('docProps/core.xml')?.async('string');
    if (coreXml) {
      entries.push(...extractXmlTagValues(coreXml, OFFICE_CORE_TAGS, 'Document'));
    }
    const appXml = await zip.file('docProps/app.xml')?.async('string');
    if (appXml) {
      entries.push(...extractXmlTagValues(appXml, OFFICE_APP_TAGS, 'Software / Chunk'));
    }
    if (zip.file('docProps/custom.xml')) {
      entries.push({ key: 'docProps/custom.xml', value: 'Custom document properties', category: 'Document' });
    }
  }

  return entries;
}

async function stripOfficeMetadata(
  bytes: Uint8Array,
  isOdf: boolean
): Promise<{ cleaned: Uint8Array; removedCount: number }> {
  const zip = await JSZip.loadAsync(bytes);
  let removedCount = 0;

  if (isOdf) {
    const metaXml = await zip.file('meta.xml')?.async('string');
    if (metaXml) {
      const res = clearXmlTags(metaXml, ODF_META_TAGS);
      removedCount += res.count;
      zip.file('meta.xml', res.xml);
    }
  } else {
    const coreXml = await zip.file('docProps/core.xml')?.async('string');
    if (coreXml) {
      const res = clearXmlTags(coreXml, OFFICE_CORE_TAGS);
      removedCount += res.count;
      zip.file('docProps/core.xml', res.xml);
    }
    const appXml = await zip.file('docProps/app.xml')?.async('string');
    if (appXml) {
      const res = clearXmlTags(appXml, OFFICE_APP_TAGS);
      removedCount += res.count;
      zip.file('docProps/app.xml', res.xml);
    }
    if (zip.file('docProps/custom.xml')) {
      zip.remove('docProps/custom.xml');
      removedCount++;
    }
  }

  const cleaned = await zip.generateAsync({ type: 'uint8array' });
  return { cleaned, removedCount };
}

// ---------------- Public API ----------------

export async function inspectFileMetadata(
  bytes: Uint8Array,
  fileName: string,
  mimeType = ''
): Promise<MetadataInspectionResult> {
  const { format, formatLabel } = detectFileFormat(fileName, mimeType, bytes);

  if (format === 'unsupported') {
    return { format, formatLabel, supported: false, lossless: false, entries: [] };
  }

  let entries: MetadataEntry[] = [];
  if (format === 'pdf') entries = await inspectPdfMetadata(bytes);
  else if (format === 'jpeg') entries = inspectJpegMetadata(bytes);
  else if (format === 'png') entries = inspectPngMetadata(bytes);
  else if (format === 'webp') entries = inspectWebpMetadata(bytes);
  else if (format === 'svg') entries = inspectSvgMetadata(bytes);
  else if (format === 'office') entries = await inspectOfficeMetadata(bytes, false);
  else if (format === 'odf') entries = await inspectOfficeMetadata(bytes, true);
  else if (format === 'image-other') {
    entries = [
      {
        key: 'Container Metadata',
        value: 'Will be stripped by re-encoding image pixels',
        category: 'Software / Chunk',
      },
    ];
  }

  return {
    format,
    formatLabel,
    supported: true,
    lossless: format !== 'image-other',
    entries,
  };
}

export async function stripFileMetadata(
  bytes: Uint8Array,
  fileName: string,
  mimeType = '',
  canvasReencode?: CanvasReencodeFn
): Promise<StripMetadataResult> {
  const { format, outputMimeType } = detectFileFormat(fileName, mimeType, bytes);

  if (format === 'pdf') {
    const { cleaned, removedCount } = await stripPdfMetadata(bytes);
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'jpeg') {
    const { cleaned, removedCount } = stripJpegMetadata(bytes);
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'png') {
    const { cleaned, removedCount } = stripPngMetadata(bytes);
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'webp') {
    const { cleaned, removedCount } = stripWebpMetadata(bytes);
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'svg') {
    const { cleaned, removedCount } = stripSvgMetadata(bytes);
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'office' || format === 'odf') {
    const { cleaned, removedCount } = await stripOfficeMetadata(bytes, format === 'odf');
    return { cleanedBytes: cleaned, outputMimeType, removedCount, method: 'lossless' };
  }
  if (format === 'image-other' && canvasReencode) {
    const res = await canvasReencode(bytes, outputMimeType);
    return {
      cleanedBytes: res.bytes,
      outputMimeType: res.mimeType,
      removedCount: 1,
      method: 're-encode',
    };
  }

  throw new Error(`Unsupported file format for metadata removal: ${fileName}`);
}
