/**
 * Client-side file encryption & decryption using Web Crypto API
 * (AES-256-GCM authenticated encryption + PBKDF2-SHA256 key derivation).
 *
 * Binary format (v1):
 *   [8 bytes]  Magic: "WTENC01\0"
 *   [1 byte]   Version: 0x01
 *   [4 bytes]  PBKDF2 iterations (uint32 big-endian)
 *   [16 bytes] Random salt
 *   [12 bytes] Random AES-GCM IV (96-bit)
 *   [N bytes]  AES-256-GCM ciphertext + 16-byte auth tag
 *              (AAD = the 41-byte header above)
 *
 * Plaintext payload inside AES-GCM:
 *   [4 bytes]  Metadata JSON byte length (uint32 big-endian)
 *   [M bytes]  UTF-8 JSON: { name: string, mimeType: string, size: number, createdAt: string }
 *   [K bytes]  Raw file bytes
 */

const MAGIC = new Uint8Array([0x57, 0x54, 0x45, 0x4e, 0x43, 0x30, 0x31, 0x00]); // "WTENC01\0"
const FORMAT_VERSION = 1;
const DEFAULT_PBKDF2_ITERATIONS = 600_000;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const HEADER_LENGTH = MAGIC.length + 1 + 4 + SALT_LENGTH + IV_LENGTH; // 41 bytes

export interface EncryptedFileMetadata {
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
}

export interface DecryptedFileResult extends EncryptedFileMetadata {
  bytes: Uint8Array;
}

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Empty' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  colorClass: string;
}

function getSubtleCrypto(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error(
      'Web Crypto API is unavailable. Please use a modern browser over HTTPS or localhost.'
    );
  }
  return cryptoObj.subtle;
}

async function deriveAesKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const passwordBytes = new TextEncoder().encode(password);

  const baseKey = await subtle.importKey(
    'raw',
    passwordBytes,
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  );
}

/**
 * Checks whether the given bytes start with our encrypted file magic header.
 */
export function isEncryptedFile(bytes: Uint8Array): boolean {
  if (bytes.length < HEADER_LENGTH + 16) {
    return false;
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Encrypts a file's raw bytes and metadata with a password using AES-256-GCM.
 */
export async function encryptFile(
  bytes: Uint8Array,
  password: string,
  metadata: { name: string; mimeType?: string },
  iterations: number = DEFAULT_PBKDF2_ITERATIONS
): Promise<Uint8Array> {
  if (!password) {
    throw new Error('Password is required to protect files.');
  }

  const subtle = getSubtleCrypto();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));

  const header = new Uint8Array(HEADER_LENGTH);
  header.set(MAGIC, 0);
  header[MAGIC.length] = FORMAT_VERSION;
  const headerView = new DataView(header.buffer);
  headerView.setUint32(MAGIC.length + 1, iterations, false);
  header.set(salt, MAGIC.length + 5);
  header.set(iv, MAGIC.length + 5 + SALT_LENGTH);

  const metaPayload: EncryptedFileMetadata = {
    name: metadata.name || 'file',
    mimeType: metadata.mimeType || 'application/octet-stream',
    size: bytes.byteLength,
    createdAt: new Date().toISOString(),
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(metaPayload));

  const plaintext = new Uint8Array(4 + metaBytes.byteLength + bytes.byteLength);
  new DataView(plaintext.buffer).setUint32(0, metaBytes.byteLength, false);
  plaintext.set(metaBytes, 4);
  plaintext.set(bytes, 4 + metaBytes.byteLength);

  const key = await deriveAesKey(password, salt, iterations, ['encrypt']);
  const ciphertextBuffer = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: header as BufferSource,
    },
    key,
    plaintext as BufferSource
  );

  const ciphertext = new Uint8Array(ciphertextBuffer);
  const output = new Uint8Array(header.byteLength + ciphertext.byteLength);
  output.set(header, 0);
  output.set(ciphertext, header.byteLength);

  return output;
}

/**
 * Decrypts a password-protected file produced by `encryptFile`.
 */
export async function decryptFile(
  encryptedBytes: Uint8Array,
  password: string
): Promise<DecryptedFileResult> {
  if (!password) {
    throw new Error('Password is required to unlock this file.');
  }

  if (!isEncryptedFile(encryptedBytes)) {
    throw new Error('This file is not a valid password-protected (.enc) archive created by this tool.');
  }

  const version = encryptedBytes[MAGIC.length];
  if (version !== FORMAT_VERSION) {
    throw new Error(`Unsupported encrypted file version (${version}).`);
  }

  const header = encryptedBytes.subarray(0, HEADER_LENGTH);
  const headerView = new DataView(
    encryptedBytes.buffer,
    encryptedBytes.byteOffset,
    HEADER_LENGTH
  );
  const iterations = headerView.getUint32(MAGIC.length + 1, false);
  if (iterations < 10_000 || iterations > 10_000_000) {
    throw new Error('Invalid key derivation parameters in file header.');
  }

  const saltOffset = MAGIC.length + 5;
  const ivOffset = saltOffset + SALT_LENGTH;
  const salt = encryptedBytes.subarray(saltOffset, ivOffset);
  const iv = encryptedBytes.subarray(ivOffset, HEADER_LENGTH);
  const ciphertext = encryptedBytes.subarray(HEADER_LENGTH);

  const subtle = getSubtleCrypto();
  const key = await deriveAesKey(password, salt, iterations, ['decrypt']);

  let plaintextBuffer: ArrayBuffer;
  try {
    plaintextBuffer = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv as BufferSource,
        additionalData: header as BufferSource,
      },
      key,
      ciphertext as BufferSource
    );
  } catch {
    throw new Error('Incorrect password or corrupted file.');
  }

  const plaintext = new Uint8Array(plaintextBuffer);
  if (plaintext.byteLength < 4) {
    throw new Error('Decrypted payload is malformed.');
  }

  const metaLen = new DataView(plaintext.buffer).getUint32(0, false);
  if (4 + metaLen > plaintext.byteLength) {
    throw new Error('Decrypted metadata header is malformed.');
  }

  const metaBytes = plaintext.subarray(4, 4 + metaLen);
  const parsedMeta = JSON.parse(
    new TextDecoder().decode(metaBytes)
  ) as Partial<EncryptedFileMetadata>;
  const fileBytes = plaintext.slice(4 + metaLen);

  return {
    bytes: fileBytes,
    name: parsedMeta.name || 'unlocked-file',
    mimeType: parsedMeta.mimeType || 'application/octet-stream',
    size: fileBytes.byteLength,
    createdAt: parsedMeta.createdAt || new Date().toISOString(),
  };
}

/**
 * Evaluates password strength for user guidance.
 */
export function evaluatePasswordStrength(password: string): PasswordStrength {
  if (!password) {
    return { score: 0, label: 'Empty', colorClass: 'bg-muted' };
  }

  let points = 0;
  if (password.length >= 8) points += 1;
  if (password.length >= 12) points += 1;
  if (password.length >= 16) points += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) points += 1;
  if (/\d/.test(password)) points += 1;
  if (/[^a-zA-Z0-9]/.test(password)) points += 1;

  if (password.length < 6 || points <= 2) {
    return { score: 1, label: 'Weak', colorClass: 'bg-destructive' };
  }
  if (points <= 3) {
    return { score: 2, label: 'Fair', colorClass: 'bg-amber-500' };
  }
  if (points <= 4) {
    return { score: 3, label: 'Good', colorClass: 'bg-sky-500' };
  }
  return { score: 4, label: 'Strong', colorClass: 'bg-emerald-500' };
}

/**
 * Generates a cryptographically random password using Web Crypto.
 */
export function generateStrongPassword(length = 20): string {
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%^&*()-_=+[]{}';
  const all = lower + upper + digits + symbols;

  const pick = (charset: string) => {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return charset[arr[0] % charset.length];
  };

  // Guarantee at least one character from each class
  const chars: string[] = [
    pick(lower),
    pick(upper),
    pick(digits),
    pick(symbols),
  ];

  while (chars.length < length) {
    chars.push(pick(all));
  }

  // Fisher-Yates shuffle with CSPRNG
  const rand = new Uint32Array(chars.length);
  globalThis.crypto.getRandomValues(rand);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

export function buildEncryptedFilename(originalName: string): string {
  return originalName.endsWith('.enc') ? originalName : `${originalName}.enc`;
}
