import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFObject,
} from 'pdf-lib';

export interface PdfProtectOptions {
  userPassword: string;
  ownerPassword?: string;
  allowPrinting?: boolean;
  allowCopying?: boolean;
  allowModifying?: boolean;
  allowAnnotating?: boolean;
}

// ISO 32000-1 §7.6.3.3 standard 32-byte password padding string
const PDF_PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

// Precomputed MD5 constants
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

/**
 * Pure-TS MD5 (RFC 1321) returning 16 bytes.
 * Required by ISO 32000-1 Standard Security Handler (V=4, R=4).
 */
function md5(input: Uint8Array): Uint8Array {
  const origLen = input.length;
  const bitLen = origLen * 8;
  const paddedLen = (((origLen + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(input, 0);
  padded[origLen] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }

      const temp = D;
      D = C;
      C = B;
      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      const rot = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      B = (B + rot) >>> 0;
      A = temp;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

/**
 * Pure-TS RC4 stream cipher (used for /O and /U key derivation in PDF R=4).
 */
function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 0xff;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
  }

  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + S[i]) & 0xff;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
    out[k] = data[k] ^ S[(S[i] + S[j]) & 0xff];
  }
  return out;
}

function padPdfPassword(password: string): Uint8Array {
  const bytes = new TextEncoder().encode(password);
  const padded = new Uint8Array(32);
  const copyLen = Math.min(bytes.length, 32);
  padded.set(bytes.subarray(0, copyLen), 0);
  if (copyLen < 32) {
    padded.set(PDF_PADDING.subarray(0, 32 - copyLen), copyLen);
  }
  return padded;
}

function computeOwnerValue(ownerPassword: string, userPassword: string): Uint8Array {
  const paddedOwner = padPdfPassword(ownerPassword || userPassword);
  let hash = md5(paddedOwner);
  for (let i = 0; i < 50; i++) {
    hash = md5(hash);
  }
  const key = hash.subarray(0, 16);

  let result = rc4(key, padPdfPassword(userPassword));
  for (let i = 1; i <= 19; i++) {
    const iterKey = new Uint8Array(16);
    for (let j = 0; j < 16; j++) {
      iterKey[j] = key[j] ^ i;
    }
    result = rc4(iterKey, result);
  }
  return result;
}

function computeFileEncryptionKey(
  userPassword: string,
  ownerValue: Uint8Array,
  permissions: number,
  fileId: Uint8Array
): Uint8Array {
  const paddedUser = padPdfPassword(userPassword);
  const input = new Uint8Array(32 + 32 + 4 + fileId.length);
  input.set(paddedUser, 0);
  input.set(ownerValue, 32);
  new DataView(input.buffer).setInt32(64, permissions, true);
  input.set(fileId, 68);

  let hash = md5(input);
  for (let i = 0; i < 50; i++) {
    hash = md5(hash.subarray(0, 16));
  }
  return hash.subarray(0, 16);
}

function computeUserValue(fileKey: Uint8Array, fileId: Uint8Array): Uint8Array {
  const input = new Uint8Array(32 + fileId.length);
  input.set(PDF_PADDING, 0);
  input.set(fileId, 32);

  let result = rc4(fileKey, md5(input));
  for (let i = 1; i <= 19; i++) {
    const iterKey = new Uint8Array(16);
    for (let j = 0; j < 16; j++) {
      iterKey[j] = fileKey[j] ^ i;
    }
    result = rc4(iterKey, result);
  }

  const out = new Uint8Array(32);
  out.set(result, 0);
  out.set(globalThis.crypto.getRandomValues(new Uint8Array(16)), 16);
  return out;
}

function computePermissionsInt(opts: PdfProtectOptions): number {
  let perms = 0xfffff0c0;
  if (opts.allowPrinting !== false) perms |= 0x0804;
  if (opts.allowModifying) perms |= 0x0428;
  if (opts.allowCopying !== false) perms |= 0x0210;
  if (opts.allowAnnotating) perms |= 0x0020;
  return perms | 0;
}

function computeObjectKeyAes(
  fileKey: Uint8Array,
  objNum: number,
  genNum: number
): Uint8Array {
  const input = new Uint8Array(fileKey.length + 5 + 4);
  input.set(fileKey, 0);
  const o = fileKey.length;
  input[o] = objNum & 0xff;
  input[o + 1] = (objNum >> 8) & 0xff;
  input[o + 2] = (objNum >> 16) & 0xff;
  input[o + 3] = genNum & 0xff;
  input[o + 4] = (genNum >> 8) & 0xff;
  // "sAlT"
  input[o + 5] = 0x73;
  input[o + 6] = 0x41;
  input[o + 7] = 0x6c;
  input[o + 8] = 0x54;
  return md5(input);
}

async function encryptAes128Cbc(
  keyBytes: Uint8Array,
  plaintext: Uint8Array
): Promise<Uint8Array> {
  const subtle = globalThis.crypto.subtle;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'AES-CBC' },
    false,
    ['encrypt']
  );
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-CBC', iv: iv as BufferSource },
      key,
      plaintext as BufferSource
    )
  );
  const out = new Uint8Array(16 + ciphertext.length);
  out.set(iv, 0);
  out.set(ciphertext, 16);
  return out;
}

function toHexString(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseHexStringBytes(hexStr: string): Uint8Array {
  const clean = hexStr.replace(/\s+/g, '');
  const even = clean.length % 2 === 1 ? `${clean}0` : clean;
  const out = new Uint8Array(even.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(even.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function encryptPdfObjectStrings(
  obj: PDFObject,
  objKey: Uint8Array
): Promise<PDFObject> {
  if (obj instanceof PDFString) {
    const raw = obj.asBytes();
    const enc = await encryptAes128Cbc(objKey, raw);
    return PDFHexString.of(toHexString(enc));
  }
  if (obj instanceof PDFHexString) {
    const raw = parseHexStringBytes(obj.asString());
    const enc = await encryptAes128Cbc(objKey, raw);
    return PDFHexString.of(toHexString(enc));
  }
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const child = obj.get(i);
      const updated = await encryptPdfObjectStrings(child, objKey);
      if (updated !== child) {
        obj.set(i, updated);
      }
    }
    return obj;
  }
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) {
      const updated = await encryptPdfObjectStrings(v, objKey);
      if (updated !== v) {
        obj.set(k, updated);
      }
    }
    return obj;
  }
  return obj;
}

/**
 * Adds standard PDF 1.6 AES-128 password protection (ISO 32000-1 V=4, R=4)
 * to a PDF document so it can be opened with a password in any standard PDF viewer.
 */
export async function passwordProtectPdf(
  pdfBytes: Uint8Array,
  options: PdfProtectOptions
): Promise<Uint8Array> {
  if (!options.userPassword) {
    throw new Error('A password is required to protect the PDF.');
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(pdfBytes, {
      updateMetadata: false,
      ignoreEncryption: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/encrypted/i.test(msg)) {
      throw new Error('This PDF is already password-protected.');
    }
    throw new Error('Could not parse the PDF file. Please ensure it is a valid PDF.');
  }

  const context = pdfDoc.context;

  // Ensure trailer /ID exists (required for PDF encryption key derivation)
  let fileId: Uint8Array;
  const existingId = context.trailerInfo.ID;
  if (existingId instanceof PDFArray && existingId.size() > 0) {
    const first = existingId.get(0);
    if (first instanceof PDFHexString) {
      fileId = parseHexStringBytes(first.asString());
    } else if (first instanceof PDFString) {
      fileId = first.asBytes();
    } else {
      fileId = globalThis.crypto.getRandomValues(new Uint8Array(16));
    }
  } else {
    fileId = globalThis.crypto.getRandomValues(new Uint8Array(16));
  }
  const idHex = PDFHexString.of(toHexString(fileId));
  context.trailerInfo.ID = context.obj([idHex, idHex]);

  const permissions = computePermissionsInt(options);
  const ownerPassword = options.ownerPassword || options.userPassword;
  const ownerValue = computeOwnerValue(ownerPassword, options.userPassword);
  const fileKey = computeFileEncryptionKey(
    options.userPassword,
    ownerValue,
    permissions,
    fileId
  );
  const userValue = computeUserValue(fileKey, fileId);

  // Encrypt all existing indirect objects (strings and streams)
  const indirectObjects = context.enumerateIndirectObjects();
  for (const [ref, obj] of indirectObjects) {
    const objKey = computeObjectKeyAes(fileKey, ref.objectNumber, ref.generationNumber);

    if (obj instanceof PDFRawStream) {
      await encryptPdfObjectStrings(obj.dict, objKey);
      const encryptedStream = await encryptAes128Cbc(objKey, obj.contents);
      const newStream = PDFRawStream.of(obj.dict, encryptedStream);
      newStream.dict.set(PDFName.of('Length'), PDFNumber.of(encryptedStream.length));
      context.assign(ref, newStream);
    } else {
      const updated = await encryptPdfObjectStrings(obj, objKey);
      if (updated !== obj) {
        context.assign(ref, updated);
      }
    }
  }

  // Build /Encrypt dictionary
  const stdCf = context.obj({
    Type: PDFName.of('CryptFilter'),
    CFM: PDFName.of('AESV2'),
    AuthEvent: PDFName.of('DocOpen'),
    Length: PDFNumber.of(16),
  });

  const cfDict = context.obj({
    StdCF: stdCf,
  });

  const encryptDict = context.obj({
    Filter: PDFName.of('Standard'),
    V: PDFNumber.of(4),
    R: PDFNumber.of(4),
    Length: PDFNumber.of(128),
    P: PDFNumber.of(permissions),
    O: PDFHexString.of(toHexString(ownerValue)),
    U: PDFHexString.of(toHexString(userValue)),
    CF: cfDict,
    StmF: PDFName.of('StdCF'),
    StrF: PDFName.of('StdCF'),
  });

  const encryptRef: PDFRef = context.register(encryptDict);
  context.trailerInfo.Encrypt = encryptRef;

  return pdfDoc.save({ useObjectStreams: false });
}
