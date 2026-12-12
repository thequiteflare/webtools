import JSZip from 'jszip';

const ZIP_MAGIC = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const DEFAULT_ITERATIONS = 100_000;

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(data as BufferSource);
  writer.close();

  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function deriveOdfAesKey(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  // ODF 1.2 start-key-generation: SHA-256(UTF-8(password))
  const passwordBytes = new TextEncoder().encode(password);
  const startKey = new Uint8Array(
    await subtle.digest('SHA-256', passwordBytes as BufferSource)
  );

  // ODF 1.2 PBKDF2 uses HMAC-SHA1 over the startKey bytes
  const baseKey = await subtle.importKey(
    'raw',
    startKey as BufferSource,
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-1',
    },
    baseKey,
    { name: 'AES-CBC', length: 256 },
    false,
    ['encrypt']
  );
}

interface ManifestEntry {
  fullPath: string;
  mediaType: string;
  uncompressedSize?: number;
  saltBase64?: string;
  ivBase64?: string;
  checksumBase64?: string;
  iterations?: number;
}

function parseManifestEntries(manifestXml: string): ManifestEntry[] {
  const entries: ManifestEntry[] = [];
  const tagRegex = /<manifest:file-entry\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(manifestXml)) !== null) {
    const attrs = match[1];
    const pathMatch = /manifest:full-path="([^"]*)"/.exec(attrs);
    const typeMatch = /manifest:media-type="([^"]*)"/.exec(attrs);
    if (pathMatch) {
      entries.push({
        fullPath: pathMatch[1],
        mediaType: typeMatch ? typeMatch[1] : '',
      });
    }
  }
  return entries;
}

function buildManifestXml(entries: ManifestEntry[]): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">',
  ];

  for (const entry of entries) {
    const pathAttr = escapeXmlAttr(entry.fullPath);
    const typeAttr = escapeXmlAttr(entry.mediaType);

    if (entry.saltBase64 && entry.ivBase64 && entry.checksumBase64) {
      lines.push(
        `  <manifest:file-entry manifest:full-path="${pathAttr}" manifest:media-type="${typeAttr}" manifest:size="${entry.uncompressedSize ?? 0}">`
      );
      lines.push(
        `    <manifest:encryption-data manifest:checksum-type="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k" manifest:checksum="${entry.checksumBase64}">`
      );
      lines.push(
        `      <manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" manifest:initialisation-vector="${entry.ivBase64}"/>`
      );
      lines.push(
        `      <manifest:start-key-generation manifest:start-key-generation-name="http://www.w3.org/2000/09/xmldsig#sha256" manifest:key-size="32"/>`
      );
      lines.push(
        `      <manifest:key-derivation manifest:key-derivation-name="PBKDF2" manifest:key-size="32" manifest:iteration-count="${entry.iterations ?? DEFAULT_ITERATIONS}" manifest:salt="${entry.saltBase64}"/>`
      );
      lines.push('    </manifest:encryption-data>');
      lines.push('  </manifest:file-entry>');
    } else {
      lines.push(
        `  <manifest:file-entry manifest:full-path="${pathAttr}" manifest:media-type="${typeAttr}"/>`
      );
    }
  }

  lines.push('</manifest:manifest>');
  return lines.join('\n');
}

/**
 * Password-protects an OpenDocument file (.odt, .ods, .odp)
 * using OASIS ODF 1.2 AES-256-CBC + PBKDF2-SHA256 encryption.
 */
export async function passwordProtectOdf(
  fileBytes: Uint8Array,
  password: string
): Promise<Uint8Array> {
  if (!password) {
    throw new Error('A password is required to protect the OpenDocument file.');
  }
  if (!startsWith(fileBytes, ZIP_MAGIC)) {
    throw new Error('Invalid OpenDocument file. Expected an .odt, .ods, or .odp file.');
  }

  const inZip = await JSZip.loadAsync(fileBytes);
  const manifestFile = inZip.file('META-INF/manifest.xml');
  if (!manifestFile) {
    throw new Error('Invalid OpenDocument archive: missing META-INF/manifest.xml.');
  }

  const manifestXml = await manifestFile.async('string');
  if (manifestXml.includes('manifest:encryption-data')) {
    throw new Error('This OpenDocument file is already password-protected.');
  }

  const existingEntries = parseManifestEntries(manifestXml);
  const mediaTypeMap = new Map<string, string>();
  for (const e of existingEntries) {
    mediaTypeMap.set(e.fullPath, e.mediaType);
  }

  const outZip = new JSZip();

  // 1. mimetype MUST be first and stored uncompressed & unencrypted
  const mimetypeFile = inZip.file('mimetype');
  if (mimetypeFile) {
    const mimeBytes = await mimetypeFile.async('uint8array');
    outZip.file('mimetype', mimeBytes, { compression: 'STORE' });
  }

  const updatedEntries: ManifestEntry[] = [];
  const rootEntry = existingEntries.find((e) => e.fullPath === '/');
  if (rootEntry) {
    updatedEntries.push(rootEntry);
  }

  const subtle = globalThis.crypto.subtle;

  // 2. Encrypt every file entry except mimetype and META-INF/manifest.xml
  for (const [relativePath, zipEntry] of Object.entries(inZip.files)) {
    if (
      zipEntry.dir ||
      relativePath === 'mimetype' ||
      relativePath === 'META-INF/manifest.xml'
    ) {
      continue;
    }

    const plainBytes = await zipEntry.async('uint8array');
    const deflated = await deflateRaw(plainBytes);

    // SHA-256 over first 1024 bytes of unencrypted deflated data
    const checksumSlice = deflated.subarray(0, Math.min(1024, deflated.length));
    const checksumBytes = new Uint8Array(
      await subtle.digest('SHA-256', checksumSlice as BufferSource)
    );

    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveOdfAesKey(password, salt, DEFAULT_ITERATIONS);

    const encrypted = new Uint8Array(
      await subtle.encrypt(
        { name: 'AES-CBC', iv: iv as BufferSource },
        key,
        deflated as BufferSource
      )
    );

    outZip.file(relativePath, encrypted, { compression: 'STORE' });

    updatedEntries.push({
      fullPath: relativePath,
      mediaType: mediaTypeMap.get(relativePath) ?? '',
      uncompressedSize: plainBytes.length,
      saltBase64: toBase64(salt),
      ivBase64: toBase64(iv),
      checksumBase64: toBase64(checksumBytes),
      iterations: DEFAULT_ITERATIONS,
    });
  }

  // Preserve directory-only entries from manifest (e.g. Thumbnails/) if any
  for (const entry of existingEntries) {
    if (
      entry.fullPath !== '/' &&
      entry.fullPath.endsWith('/') &&
      !updatedEntries.some((u) => u.fullPath === entry.fullPath)
    ) {
      updatedEntries.push(entry);
    }
  }

  // 3. Write updated META-INF/manifest.xml (unencrypted)
  const newManifestXml = buildManifestXml(updatedEntries);
  outZip.file('META-INF/manifest.xml', newManifestXml, { compression: 'DEFLATE' });

  return outZip.generateAsync({ type: 'uint8array' });
}
