import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { passwordProtectPdf } from '../../../lib/pdfEncrypt';
import { passwordProtectOffice } from '../../../lib/officeEncrypt';
import { passwordProtectOdf } from '../../../lib/odfEncrypt';

async function buildSamplePdf(text = 'Confidential PDF Content'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText(text, { x: 40, y: 200, size: 16, font });
  doc.setTitle('Secret Report');
  return doc.save();
}

describe('PDF Password Protection (ISO 32000-1 AES-128)', () => {
  it('protects a PDF so pdfjs-dist requires the password and decrypts with user/owner passwords', async () => {
    const rawPdf = await buildSamplePdf('Top Secret 2026');
    const protectedPdf = await passwordProtectPdf(rawPdf, {
      userPassword: 'open-user-123',
      ownerPassword: 'admin-owner-456',
      allowPrinting: true,
      allowCopying: false,
    });

    // 1. No password -> PasswordException (NEED_PASSWORD = 1)
    await expect(
      pdfjsLib.getDocument({ data: new Uint8Array(protectedPdf) }).promise
    ).rejects.toMatchObject({ name: 'PasswordException', code: 1 });

    // 2. Wrong password -> PasswordException (INCORRECT_PASSWORD = 2)
    await expect(
      pdfjsLib.getDocument({ data: new Uint8Array(protectedPdf), password: 'wrong' }).promise
    ).rejects.toMatchObject({ name: 'PasswordException', code: 2 });

    // 3. Correct user password -> opens & extracts original text
    const userDoc = await pdfjsLib.getDocument({
      data: new Uint8Array(protectedPdf),
      password: 'open-user-123',
    }).promise;
    expect(userDoc.numPages).toBe(1);
    const page = await userDoc.getPage(1);
    const textContent = await page.getTextContent();
    const joinedText = textContent.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ');
    expect(joinedText).toContain('Top Secret 2026');
    await userDoc.cleanup?.();

    // 4. Correct owner password -> also opens
    const ownerDoc = await pdfjsLib.getDocument({
      data: new Uint8Array(protectedPdf),
      password: 'admin-owner-456',
    }).promise;
    expect(ownerDoc.numPages).toBe(1);
    await ownerDoc.cleanup?.();
  });

  it('rejects already-encrypted PDFs and empty passwords', async () => {
    const rawPdf = await buildSamplePdf();
    await expect(passwordProtectPdf(rawPdf, { userPassword: '' })).rejects.toThrow(
      /password is required/i
    );

    const protectedPdf = await passwordProtectPdf(rawPdf, {
      userPassword: 'pass1',
    });
    await expect(
      passwordProtectPdf(protectedPdf, { userPassword: 'pass2' })
    ).rejects.toThrow(/already password-protected/i);
  });
});

describe('Office Document Password Protection (MS-OFFCRYPTO Agile Encryption)', () => {
  it('wraps a .docx ZIP in an OLE2 CFB container with Agile EncryptionInfo', async () => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file('word/document.xml', '<w:document><w:body><w:p>Hello</w:p></w:body></w:document>');
    const docxBytes = await zip.generateAsync({ type: 'uint8array' });

    const protectedDocx = await passwordProtectOffice(docxBytes, 'OfficePass!99');

    // Verify OLE2 CFB magic header
    expect(Array.from(protectedDocx.subarray(0, 8))).toEqual([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
    ]);

    // Verify EncryptionInfo XML is embedded in the container
    const decodedAscii = new TextDecoder('latin1').decode(protectedDocx);
    expect(decodedAscii).toContain('http://schemas.microsoft.com/office/2006/encryption');
    expect(decodedAscii).toContain('ChainingModeCBC');
    expect(decodedAscii).toContain('SHA512');

    // Re-protecting an already-encrypted CFB file should be rejected
    await expect(passwordProtectOffice(protectedDocx, 'AnotherPass')).rejects.toThrow(
      /already be encrypted/i
    );
  });

  it('rejects non-OOXML files and empty passwords', async () => {
    const notZip = new TextEncoder().encode('not a docx file');
    await expect(passwordProtectOffice(notZip, 'secret')).rejects.toThrow(
      /invalid office open xml/i
    );
    await expect(passwordProtectOffice(notZip, '')).rejects.toThrow(
      /password is required/i
    );
  });
});

describe('OpenDocument Password Protection (OASIS ODF 1.2 AES-256-CBC)', () => {
  it('encrypts .odt entries and updates META-INF/manifest.xml', async () => {
    const zip = new JSZip();
    zip.file('mimetype', 'application/vnd.oasis.opendocument.text', {
      compression: 'STORE',
    });
    const originalContentXml =
      '<?xml version="1.0" encoding="UTF-8"?><office:document-content>Secret LibreOffice Text</office:document-content>';
    zip.file('content.xml', originalContentXml);
    zip.file(
      'META-INF/manifest.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`
    );

    const odtBytes = await zip.generateAsync({ type: 'uint8array' });
    const protectedOdt = await passwordProtectOdf(odtBytes, 'LibrePass#2026');

    const outZip = await JSZip.loadAsync(protectedOdt);
    expect(await outZip.file('mimetype')?.async('string')).toBe(
      'application/vnd.oasis.opendocument.text'
    );

    const manifestOut = await outZip.file('META-INF/manifest.xml')?.async('string');
    expect(manifestOut).toContain('manifest:encryption-data');
    expect(manifestOut).toContain('http://www.w3.org/2001/04/xmlenc#aes256-cbc');
    expect(manifestOut).toContain('urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k');
    expect(manifestOut).toContain('http://www.w3.org/2000/09/xmldsig#sha256');

    // Verify content.xml is no longer plaintext
    const encryptedContent = await outZip.file('content.xml')?.async('uint8array');
    expect(encryptedContent).toBeDefined();
    expect(new TextDecoder('latin1').decode(encryptedContent!)).not.toContain(
      'Secret LibreOffice Text'
    );

    // Re-protecting an already-encrypted ODF should be rejected
    await expect(passwordProtectOdf(protectedOdt, 'AnotherPass')).rejects.toThrow(
      /already password-protected/i
    );
  });

  it('rejects non-ODF files and empty passwords', async () => {
    const notZip = new TextEncoder().encode('plain text');
    await expect(passwordProtectOdf(notZip, 'pass')).rejects.toThrow(
      /invalid opendocument/i
    );
    await expect(passwordProtectOdf(notZip, '')).rejects.toThrow(
      /password is required/i
    );
  });
});
