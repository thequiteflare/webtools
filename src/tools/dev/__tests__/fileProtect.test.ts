import { describe, it, expect } from 'vitest';
import {
  encryptFile,
  decryptFile,
  isEncryptedFile,
  evaluatePasswordStrength,
  generateStrongPassword,
  buildEncryptedFilename,
} from '../../../lib/fileCrypto';

describe('File Password Protection (AES-256-GCM + PBKDF2)', () => {
  it('encrypts and decrypts binary data while preserving metadata', async () => {
    const original = new Uint8Array([0, 1, 2, 3, 255, 128, 64, 32, 16, 8]);
    const encrypted = await encryptFile(
      original,
      'S3cur3-P@ssw0rd!',
      { name: 'secret-report.pdf', mimeType: 'application/pdf' },
      10_000
    );

    expect(isEncryptedFile(encrypted)).toBe(true);
    expect(isEncryptedFile(original)).toBe(false);
    expect(encrypted.byteLength).toBeGreaterThan(original.byteLength);

    const decrypted = await decryptFile(encrypted, 'S3cur3-P@ssw0rd!');
    expect(decrypted.name).toBe('secret-report.pdf');
    expect(decrypted.mimeType).toBe('application/pdf');
    expect(decrypted.size).toBe(original.byteLength);
    expect(Array.from(decrypted.bytes)).toEqual(Array.from(original));
  });

  it('supports default PBKDF2 iteration count roundtrip', async () => {
    const payload = new TextEncoder().encode('Confidential payload 123');
    const encrypted = await encryptFile(payload, 'default-iter-pass', {
      name: 'notes.txt',
      mimeType: 'text/plain',
    });
    const decrypted = await decryptFile(encrypted, 'default-iter-pass');
    expect(new TextDecoder().decode(decrypted.bytes)).toBe('Confidential payload 123');
    expect(decrypted.name).toBe('notes.txt');
  });

  it('handles empty files and unicode filenames/passwords', async () => {
    const empty = new Uint8Array(0);
    const encrypted = await encryptFile(
      empty,
      'пароль-🔐-123',
      { name: 'résumé-日本語.docx', mimeType: 'application/octet-stream' },
      10_000
    );

    const decrypted = await decryptFile(encrypted, 'пароль-🔐-123');
    expect(decrypted.bytes.byteLength).toBe(0);
    expect(decrypted.name).toBe('résumé-日本語.docx');
  });

  it('rejects wrong password', async () => {
    const data = new TextEncoder().encode('top secret');
    const encrypted = await encryptFile(
      data,
      'correct-password',
      { name: 'keys.json', mimeType: 'application/json' },
      10_000
    );

    await expect(decryptFile(encrypted, 'wrong-password')).rejects.toThrow(
      /incorrect password/i
    );
  });

  it('rejects tampered ciphertext and tampered header (AAD)', async () => {
    const data = new TextEncoder().encode('integrity check');
    const encrypted = await encryptFile(
      data,
      'integrity-pass',
      { name: 'data.bin' },
      10_000
    );

    // Tamper with ciphertext byte
    const tamperedBody = new Uint8Array(encrypted);
    tamperedBody[tamperedBody.length - 1] ^= 0xff;
    await expect(decryptFile(tamperedBody, 'integrity-pass')).rejects.toThrow(
      /incorrect password or corrupted file/i
    );

    // Tamper with salt in header (authenticated via AAD)
    const tamperedHeader = new Uint8Array(encrypted);
    tamperedHeader[15] ^= 0x01;
    await expect(decryptFile(tamperedHeader, 'integrity-pass')).rejects.toThrow(
      /incorrect password or corrupted file/i
    );
  });

  it('rejects non-encrypted files', async () => {
    const plain = new TextEncoder().encode('plain text file');
    expect(isEncryptedFile(plain)).toBe(false);
    await expect(decryptFile(plain, 'any-pass')).rejects.toThrow(/not a valid/i);
  });

  it('evaluates password strength and generates strong random passwords', () => {
    expect(evaluatePasswordStrength('').score).toBe(0);
    expect(evaluatePasswordStrength('1234').score).toBe(1);
    expect(evaluatePasswordStrength('Abcdef12').score).toBeGreaterThanOrEqual(2);

    const generated = generateStrongPassword(24);
    expect(generated).toHaveLength(24);
    expect(evaluatePasswordStrength(generated).score).toBe(4);
  });

  it('builds encrypted filenames without double .enc extension', () => {
    expect(buildEncryptedFilename('photo.png')).toBe('photo.png.enc');
    expect(buildEncryptedFilename('photo.png.enc')).toBe('photo.png.enc');
  });
});
