import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import {
  inspectFileMetadata,
  stripFileMetadata,
} from '../../../lib/metadataUtils';

function buildSampleJpegWithExifAndComment(): Uint8Array {
  // SOI (FF D8) + APP1 Exif (FF E1 len=10 "Exif\0\0..") + COM (FF FE len=8 "secret") + SOS (FF DA 00 02) + EOI (FF D9)
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x01, 0x02,
    0xff, 0xfe, 0x00, 0x08, 0x73, 0x65, 0x63, 0x72, 0x65, 0x74,
    0xff, 0xda, 0x00, 0x02, 0x11, 0x22,
    0xff, 0xd9,
  ]);
}

function buildSamplePngWithTextChunk(): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Minimal IHDR (13 bytes data)
  const ihdr = new Uint8Array([
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, // IHDR
    0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0,
    0, 0, 0, 0, // CRC placeholder
  ]);
  // tEXt chunk: "Author\0Jane" (11 bytes)
  const textPayload = new TextEncoder().encode('Author\0Jane');
  const textChunk = new Uint8Array(12 + textPayload.length);
  textChunk[3] = textPayload.length;
  textChunk.set(new TextEncoder().encode('tEXt'), 4);
  textChunk.set(textPayload, 8);
  // IEND chunk
  const iend = new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

  const out = new Uint8Array(sig.length + ihdr.length + textChunk.length + iend.length);
  let pos = 0;
  for (const part of [sig, ihdr, textChunk, iend]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildSampleWebpWithExif(): Uint8Array {
  // RIFF <size> WEBP + VP8X (flags=0x08 EXIF) + EXIF ("exif")
  const buf = new Uint8Array(12 + 18 + 12);
  buf.set(new TextEncoder().encode('RIFF'), 0);
  // file size = total - 8 = 34
  buf[4] = 34;
  buf.set(new TextEncoder().encode('WEBP'), 8);

  // VP8X chunk (size 10)
  buf.set(new TextEncoder().encode('VP8X'), 12);
  buf[16] = 10;
  buf[20] = 0x08; // EXIF flag set

  // EXIF chunk (size 4)
  buf.set(new TextEncoder().encode('EXIF'), 30);
  buf[34] = 4;
  buf.set(new TextEncoder().encode('exif'), 38);

  return buf;
}

describe('Metadata Remover Engine', () => {
  it('inspects and strips PDF metadata', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    doc.setTitle('Confidential Report');
    doc.setAuthor('Alice Smith');
    doc.setCreator('Secret Editor');
    const bytes = await doc.save();

    const inspection = await inspectFileMetadata(bytes, 'report.pdf', 'application/pdf');
    expect(inspection.supported).toBe(true);
    expect(inspection.format).toBe('pdf');
    expect(inspection.entries.some(e => e.key === 'Author' && e.value === 'Alice Smith')).toBe(true);

    const { cleanedBytes, removedCount } = await stripFileMetadata(bytes, 'report.pdf', 'application/pdf');
    expect(removedCount).toBeGreaterThanOrEqual(3);

    const reloaded = await PDFDocument.load(cleanedBytes, { updateMetadata: false });
    expect(reloaded.getTitle() || '').toBe('');
    expect(reloaded.getAuthor() || '').toBe('');
    expect(reloaded.getCreator() || '').toBe('');
  });

  it('losslessly strips EXIF and COM segments from JPEG', async () => {
    const jpeg = buildSampleJpegWithExifAndComment();
    const inspection = await inspectFileMetadata(jpeg, 'photo.jpg', 'image/jpeg');
    expect(inspection.entries).toHaveLength(2);

    const { cleanedBytes, removedCount, method } = await stripFileMetadata(jpeg, 'photo.jpg', 'image/jpeg');
    expect(method).toBe('lossless');
    expect(removedCount).toBe(2);

    const after = await inspectFileMetadata(cleanedBytes, 'photo.jpg', 'image/jpeg');
    expect(after.entries).toHaveLength(0);
    // Verify SOI and SOS+EOI are still intact
    expect(cleanedBytes[0]).toBe(0xff);
    expect(cleanedBytes[1]).toBe(0xd8);
    expect(cleanedBytes[cleanedBytes.length - 2]).toBe(0xff);
    expect(cleanedBytes[cleanedBytes.length - 1]).toBe(0xd9);
  });

  it('losslessly strips tEXt metadata chunks from PNG', async () => {
    const png = buildSamplePngWithTextChunk();
    const inspection = await inspectFileMetadata(png, 'image.png', 'image/png');
    expect(inspection.entries).toHaveLength(1);
    expect(inspection.entries[0].key).toContain('Author');

    const { cleanedBytes, removedCount } = await stripFileMetadata(png, 'image.png', 'image/png');
    expect(removedCount).toBe(1);

    const after = await inspectFileMetadata(cleanedBytes, 'image.png', 'image/png');
    expect(after.entries).toHaveLength(0);
  });

  it('losslessly strips EXIF chunk and VP8X EXIF flag from WebP', async () => {
    const webp = buildSampleWebpWithExif();
    const inspection = await inspectFileMetadata(webp, 'pic.webp', 'image/webp');
    expect(inspection.entries).toHaveLength(1);

    const { cleanedBytes, removedCount } = await stripFileMetadata(webp, 'pic.webp', 'image/webp');
    expect(removedCount).toBe(1);
    // VP8X flag byte at offset 20 should have EXIF bit (0x08) cleared
    expect(cleanedBytes[20] & 0x08).toBe(0);

    const after = await inspectFileMetadata(cleanedBytes, 'pic.webp', 'image/webp');
    expect(after.entries).toHaveLength(0);
  });

  it('strips metadata, comments, and editor attributes from SVG', async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" inkscape:version="1.3"><!-- Created with Inkscape --><metadata><rdf:RDF>secret</rdf:RDF></metadata><rect width="10" height="10"/></svg>'
    );
    const inspection = await inspectFileMetadata(svg, 'icon.svg', 'image/svg+xml');
    expect(inspection.entries).toHaveLength(3);

    const { cleanedBytes, removedCount } = await stripFileMetadata(svg, 'icon.svg', 'image/svg+xml');
    expect(removedCount).toBe(3);

    const cleanedStr = new TextDecoder().decode(cleanedBytes);
    expect(cleanedStr).not.toContain('<metadata>');
    expect(cleanedStr).not.toContain('Created with Inkscape');
    expect(cleanedStr).not.toContain('inkscape:version');
    expect(cleanedStr).toContain('<rect width="10" height="10"/>');
  });

  it('inspects and strips metadata from DOCX Office files', async () => {
    const zip = new JSZip();
    zip.file(
      'docProps/core.xml',
      '<cp:coreProperties><dc:creator>Bob</dc:creator><dc:title>Secret Plan</dc:title></cp:coreProperties>'
    );
    zip.file('docProps/app.xml', '<Properties><Company>Acme Corp</Company></Properties>');
    zip.file('word/document.xml', '<w:document><w:body><w:p>Hello</w:p></w:body></w:document>');
    const docxBytes = await zip.generateAsync({ type: 'uint8array' });

    const inspection = await inspectFileMetadata(docxBytes, 'plan.docx');
    expect(inspection.format).toBe('office');
    expect(inspection.entries.some(e => e.value === 'Bob')).toBe(true);
    expect(inspection.entries.some(e => e.value === 'Acme Corp')).toBe(true);

    const { cleanedBytes, removedCount } = await stripFileMetadata(docxBytes, 'plan.docx');
    expect(removedCount).toBe(3);

    const after = await inspectFileMetadata(cleanedBytes, 'plan.docx');
    expect(after.entries).toHaveLength(0);
  });
});
