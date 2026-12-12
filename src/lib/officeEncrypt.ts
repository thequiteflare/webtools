/**
 * Client-side Office Open XML (.docx, .xlsx, .pptx) password protection
 * using MS-OFFCRYPTO Agile Encryption (AES-256-CBC + SHA-512)
 * packaged in an OLE2 Compound File Binary (CFB v3) container.
 */

const CFB_MAGIC = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

const SECTOR_SIZE = 512;
const MINI_SECTOR_SIZE = 64;
const MINI_STREAM_CUTOFF = 4096;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const NOSTREAM = 0xffffffff;

const SPIN_COUNT = 100_000;
const SEGMENT_SIZE = 4096;

// MS-OFFCRYPTO §2.3.4.11 & §2.3.4.12 block keys
const BLOCK_KEY_VERIFIER_HASH_INPUT = new Uint8Array([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]);
const BLOCK_KEY_VERIFIER_HASH_VALUE = new Uint8Array([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]);
const BLOCK_KEY_ENCRYPTED_KEY_VALUE = new Uint8Array([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);
const BLOCK_KEY_DATA_INTEGRITY_HMAC_KEY = new Uint8Array([0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6]);
const BLOCK_KEY_DATA_INTEGRITY_HMAC_VALUE = new Uint8Array([0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33]);

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function uint32LE(value: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value >>> 0, true);
  return buf;
}

function uint64LE(value: number): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setUint32(0, value >>> 0, true);
  view.setUint32(4, Math.floor(value / 0x100000000) >>> 0, true);
  return buf;
}

function encodeUtf16LE(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) {
    view.setUint16(i * 2, str.charCodeAt(i), true);
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function sha512(data: Uint8Array): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest('SHA-512', data as BufferSource);
  return new Uint8Array(digest);
}

async function hmacSha512(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );
  const sig = await subtle.sign('HMAC', key, data as BufferSource);
  return new Uint8Array(sig);
}

/**
 * AES-256-CBC encryption without appending an extra PKCS#7 padding block.
 * Input must be padded to a 16-byte multiple (zero-padded per MS-OFFCRYPTO).
 */
async function aes256CbcNoPadEncrypt(
  keyBytes: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array
): Promise<Uint8Array> {
  const paddedLen = Math.ceil(plaintext.length / 16) * 16;
  const padded = new Uint8Array(paddedLen);
  padded.set(plaintext, 0);

  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'AES-CBC' },
    false,
    ['encrypt']
  );
  const encrypted = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-CBC', iv: iv as BufferSource },
      key,
      padded as BufferSource
    )
  );
  // Web Crypto appends a 16-byte PKCS#7 block; slice to exact paddedLen
  return encrypted.subarray(0, paddedLen);
}

async function deriveAgilePasswordHash(
  password: string,
  salt: Uint8Array,
  spinCount: number
): Promise<Uint8Array> {
  const subtle = globalThis.crypto.subtle;
  const pwBytes = encodeUtf16LE(password);
  let h = new Uint8Array(
    await subtle.digest('SHA-512', concatBytes(salt, pwBytes) as BufferSource)
  );

  const iterBuf = new Uint8Array(4 + h.length);
  const iterView = new DataView(iterBuf.buffer);
  for (let i = 0; i < spinCount; i++) {
    iterView.setUint32(0, i, true);
    iterBuf.set(h, 4);
    h = new Uint8Array(await subtle.digest('SHA-512', iterBuf as BufferSource));
  }
  return h;
}

async function deriveAgileKey(
  baseHash: Uint8Array,
  blockKey: Uint8Array,
  keyBytesLen = 32
): Promise<Uint8Array> {
  const h = await sha512(concatBytes(baseHash, blockKey));
  return h.subarray(0, keyBytesLen);
}

async function deriveAgileIv(
  salt: Uint8Array,
  blockKey: Uint8Array,
  ivLen = 16
): Promise<Uint8Array> {
  const h = await sha512(concatBytes(salt, blockKey));
  return h.subarray(0, ivLen);
}

/**
 * Builds a valid OLE2 Compound File Binary (CFB v3) containing:
 *  - Root Entry (with MiniStream holding EncryptionInfo)
 *  - EncryptionInfo (< 4096 bytes -> MiniStream)
 *  - EncryptedPackage (>= 4096 bytes -> regular FAT sectors)
 */
function buildCfbContainer(
  encryptionInfo: Uint8Array,
  encryptedPackage: Uint8Array
): Uint8Array {
  // Pad EncryptedPackage stream allocation to at least 4096 bytes in FAT if smaller
  const pkgSectorsCount = Math.max(
    Math.ceil(Math.max(encryptedPackage.length, MINI_STREAM_CUTOFF) / SECTOR_SIZE),
    1
  );
  const miniSectorsCount = Math.ceil(encryptionInfo.length / MINI_SECTOR_SIZE);
  const miniStreamByteLen = miniSectorsCount * MINI_SECTOR_SIZE;
  const miniStreamSectorsCount = Math.ceil(miniStreamByteLen / SECTOR_SIZE);

  // Sector layout:
  // 0: Directory sector (1 sector = 4 entries * 128 bytes)
  // 1: MiniFAT sector (1 sector = 128 entries * 4 bytes)
  // 2 .. 2 + miniStreamSectorsCount - 1: MiniStream (holds EncryptionInfo)
  // next .. : EncryptedPackage sectors
  // last .. : FAT sectors
  const dirStart = 0;
  const miniFatStart = 1;
  const miniStreamStart = 2;
  const pkgStart = miniStreamStart + miniStreamSectorsCount;
  const dataSectorsTotal = pkgStart + pkgSectorsCount;

  const entriesPerFatSector = SECTOR_SIZE / 4; // 128
  let fatSectorsCount = Math.ceil(dataSectorsTotal / entriesPerFatSector);
  while (
    Math.ceil((dataSectorsTotal + fatSectorsCount) / entriesPerFatSector) >
    fatSectorsCount
  ) {
    fatSectorsCount++;
  }
  const fatStart = dataSectorsTotal;
  const totalSectors = fatStart + fatSectorsCount;

  const output = new Uint8Array(SECTOR_SIZE + totalSectors * SECTOR_SIZE);
  const view = new DataView(output.buffer);

  // 1. CFB Header (512 bytes)
  output.set(CFB_MAGIC, 0);
  view.setUint16(0x18, 0x003e, true); // Minor version
  view.setUint16(0x1a, 0x0003, true); // Major version 3 (512-byte sectors)
  view.setUint16(0x1c, 0xfffe, true); // Little-endian byte order
  view.setUint16(0x1e, 9, true); // Sector shift (2^9 = 512)
  view.setUint16(0x20, 6, true); // Mini sector shift (2^6 = 64)
  view.setUint32(0x2c, fatSectorsCount, true); // Number of FAT sectors
  view.setUint32(0x30, dirStart, true); // First directory sector
  view.setUint32(0x38, MINI_STREAM_CUTOFF, true); // Mini stream cutoff (4096)
  view.setUint32(0x3c, miniFatStart, true); // First MiniFAT sector
  view.setUint32(0x40, 1, true); // Number of MiniFAT sectors
  view.setUint32(0x44, ENDOFCHAIN, true); // First DIFAT sector
  view.setUint32(0x48, 0, true); // Number of DIFAT sectors

  // DIFAT array in header (up to 109 FAT sector locations at offset 0x4c)
  for (let i = 0; i < 109; i++) {
    view.setUint32(0x4c + i * 4, i < fatSectorsCount ? fatStart + i : FREESECT, true);
  }

  // Helper to write a directory entry (128 bytes)
  const writeDirEntry = (
    index: number,
    name: string,
    objType: number, // 5 = Root, 2 = Stream
    leftSibling: number,
    rightSibling: number,
    child: number,
    startSector: number,
    streamSize: number
  ) => {
    const base = SECTOR_SIZE + dirStart * SECTOR_SIZE + index * 128;
    const nameBytes = encodeUtf16LE(name);
    output.set(nameBytes, base);
    view.setUint16(base + 0x40, nameBytes.length + 2, true); // Name length incl null
    output[base + 0x42] = objType;
    output[base + 0x43] = 1; // Color: black
    view.setUint32(base + 0x44, leftSibling, true);
    view.setUint32(base + 0x48, rightSibling, true);
    view.setUint32(base + 0x4c, child, true);
    view.setUint32(base + 0x74, startSector, true);
    view.setUint32(base + 0x78, streamSize, true);
  };

  // Entry 0: Root Entry (child = 1)
  writeDirEntry(0, 'Root Entry', 5, NOSTREAM, NOSTREAM, 1, miniStreamStart, miniStreamByteLen);
  // Entry 1: EncryptionInfo (right sibling = 2)
  writeDirEntry(1, 'EncryptionInfo', 2, NOSTREAM, 2, NOSTREAM, 0, encryptionInfo.length);
  // Entry 2: EncryptedPackage
  writeDirEntry(2, 'EncryptedPackage', 2, NOSTREAM, NOSTREAM, NOSTREAM, pkgStart, encryptedPackage.length);
  // Entry 3: Empty unused entry (zeroed)

  // 2. MiniFAT sector
  const miniFatOffset = SECTOR_SIZE + miniFatStart * SECTOR_SIZE;
  for (let i = 0; i < entriesPerFatSector; i++) {
    let val = FREESECT;
    if (i < miniSectorsCount - 1) val = i + 1;
    else if (i === miniSectorsCount - 1) val = ENDOFCHAIN;
    view.setUint32(miniFatOffset + i * 4, val, true);
  }

  // 3. MiniStream (EncryptionInfo)
  output.set(encryptionInfo, SECTOR_SIZE + miniStreamStart * SECTOR_SIZE);

  // 4. EncryptedPackage stream
  output.set(encryptedPackage, SECTOR_SIZE + pkgStart * SECTOR_SIZE);

  // 5. FAT sectors
  const fatOffset = SECTOR_SIZE + fatStart * SECTOR_SIZE;
  for (let s = 0; s < fatSectorsCount * entriesPerFatSector; s++) {
    let val = FREESECT;
    if (s === dirStart || s === miniFatStart) {
      val = ENDOFCHAIN;
    } else if (s >= miniStreamStart && s < miniStreamStart + miniStreamSectorsCount) {
      val = s < miniStreamStart + miniStreamSectorsCount - 1 ? s + 1 : ENDOFCHAIN;
    } else if (s >= pkgStart && s < pkgStart + pkgSectorsCount) {
      val = s < pkgStart + pkgSectorsCount - 1 ? s + 1 : ENDOFCHAIN;
    } else if (s >= fatStart && s < totalSectors) {
      val = FATSECT;
    }
    view.setUint32(fatOffset + s * 4, val, true);
  }

  return output;
}

/**
 * Password-protects an Office Open XML file (.docx, .xlsx, .pptx)
 * using MS-OFFCRYPTO Agile Encryption (AES-256-CBC + SHA-512).
 */
export async function passwordProtectOffice(
  fileBytes: Uint8Array,
  password: string
): Promise<Uint8Array> {
  if (!password) {
    throw new Error('A password is required to protect the Office document.');
  }
  if (startsWith(fileBytes, CFB_MAGIC)) {
    throw new Error('This Office file appears to already be encrypted or is a legacy binary format (.doc/.xls/.ppt).');
  }
  if (!startsWith(fileBytes, ZIP_MAGIC)) {
    throw new Error('Invalid Office Open XML file. Expected a .docx, .xlsx, or .pptx file.');
  }

  const keyDataSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const keyEncryptorSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const packageKey = globalThis.crypto.getRandomValues(new Uint8Array(32)); // AES-256
  const hmacKey = globalThis.crypto.getRandomValues(new Uint8Array(64)); // SHA-512
  const verifierInput = globalThis.crypto.getRandomValues(new Uint8Array(16));

  // Encrypt package in 4096-byte segments
  const segmentCount = Math.max(Math.ceil(fileBytes.length / SEGMENT_SIZE), 1);
  const encryptedSegments: Uint8Array[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const start = i * SEGMENT_SIZE;
    const end = Math.min(start + SEGMENT_SIZE, fileBytes.length);
    const chunk = fileBytes.subarray(start, end);
    const iv = await deriveAgileIv(keyDataSalt, uint32LE(i), 16);
    const encChunk = await aes256CbcNoPadEncrypt(packageKey, iv, chunk);
    encryptedSegments.push(encChunk);
  }

  const encryptedPackage = concatBytes(uint64LE(fileBytes.length), ...encryptedSegments);

  // Data integrity HMAC
  const hmacValue = await hmacSha512(hmacKey, encryptedPackage);
  const encryptedHmacKey = await aes256CbcNoPadEncrypt(
    packageKey,
    await deriveAgileIv(keyDataSalt, BLOCK_KEY_DATA_INTEGRITY_HMAC_KEY, 16),
    hmacKey
  );
  const encryptedHmacValue = await aes256CbcNoPadEncrypt(
    packageKey,
    await deriveAgileIv(keyDataSalt, BLOCK_KEY_DATA_INTEGRITY_HMAC_VALUE, 16),
    hmacValue
  );

  // Password key encryptor
  const pwHash = await deriveAgilePasswordHash(password, keyEncryptorSalt, SPIN_COUNT);
  const verifierHash = await sha512(verifierInput);

  const encryptedVerifierHashInput = await aes256CbcNoPadEncrypt(
    await deriveAgileKey(pwHash, BLOCK_KEY_VERIFIER_HASH_INPUT, 32),
    keyEncryptorSalt,
    verifierInput
  );
  const encryptedVerifierHashValue = await aes256CbcNoPadEncrypt(
    await deriveAgileKey(pwHash, BLOCK_KEY_VERIFIER_HASH_VALUE, 32),
    keyEncryptorSalt,
    verifierHash
  );
  const encryptedKeyValue = await aes256CbcNoPadEncrypt(
    await deriveAgileKey(pwHash, BLOCK_KEY_ENCRYPTED_KEY_VALUE, 32),
    keyEncryptorSalt,
    packageKey
  );

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password">
  <keyData saltSize="16" blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" saltValue="${toBase64(keyDataSalt)}"/>
  <dataIntegrity encryptedHmacKey="${toBase64(encryptedHmacKey)}" encryptedHmacValue="${toBase64(encryptedHmacValue)}"/>
  <keyEncryptors>
    <keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password">
      <p:encryptedKey spinCount="${SPIN_COUNT}" saltSize="16" blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" saltValue="${toBase64(keyEncryptorSalt)}" encryptedVerifierHashInput="${toBase64(encryptedVerifierHashInput)}" encryptedVerifierHashValue="${toBase64(encryptedVerifierHashValue)}" encryptedKeyValue="${toBase64(encryptedKeyValue)}"/>
    </keyEncryptor>
  </keyEncryptors>
</encryption>`;

  const xmlBytes = new TextEncoder().encode(xml);
  const encryptionInfoHeader = new Uint8Array(8);
  const infoView = new DataView(encryptionInfoHeader.buffer);
  infoView.setUint16(0, 4, true); // Major version 4
  infoView.setUint16(2, 4, true); // Minor version 4 (Agile)
  infoView.setUint32(4, 0x40, true); // Flags: fAgile

  const encryptionInfo = concatBytes(encryptionInfoHeader, xmlBytes);
  return buildCfbContainer(encryptionInfo, encryptedPackage);
}
