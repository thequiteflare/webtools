import { useState } from 'react';
import JSZip from 'jszip';
import {
  Lock,
  Unlock,
  Eye,
  EyeOff,
  KeyRound,
  Copy,
  Check,
  Download,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Archive,
  File as FileIcon,
} from 'lucide-react';
import { FileDropzone } from '../../components/shared/FileDropzone';
import { downloadFile, formatBytes } from '../../lib/pdfUtils';
import {
  encryptFile,
  decryptFile,
  isEncryptedFile,
  evaluatePasswordStrength,
  generateStrongPassword,
  buildEncryptedFilename,
} from '../../lib/fileCrypto';

type Mode = 'protect' | 'unlock';

interface QueuedFile {
  id: string;
  file: File;
  bytes: Uint8Array;
  isEncryptedFormat: boolean;
  outputBytes?: Uint8Array;
  outputName?: string;
  outputMimeType?: string;
  error?: string;
}

export default function FileEncryptor() {
  const [mode, setMode] = useState<Mode>('protect');
  const [items, setItems] = useState<QueuedFile[]>([]);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const [bundleAsZip, setBundleAsZip] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [bundleResult, setBundleResult] = useState<{
    bytes: Uint8Array;
    name: string;
  } | null>(null);

  const strength = evaluatePasswordStrength(password);
  const passwordsMatch =
    mode === 'unlock' || confirmPassword.length === 0 || password === confirmPassword;
  const canSubmit =
    items.length > 0 &&
    password.length > 0 &&
    (mode === 'unlock' || (confirmPassword.length > 0 && password === confirmPassword)) &&
    !isProcessing;

  const handleModeChange = (nextMode: Mode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setGlobalError(null);
    setBundleResult(null);
    // Clear processed outputs when switching modes so state stays consistent
    setItems((prev) =>
      prev.map((item) => ({
        ...item,
        outputBytes: undefined,
        outputName: undefined,
        outputMimeType: undefined,
        error: undefined,
      }))
    );
  };

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    setGlobalError(null);
    setBundleResult(null);

    try {
      const loaded: QueuedFile[] = [];
      for (const file of files) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        loaded.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          bytes,
          isEncryptedFormat: isEncryptedFile(bytes),
        });
      }
      setItems((prev) => [...prev, ...loaded]);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Failed to read selected file(s).'
      );
    }
  };

  const handleRemoveItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    setBundleResult(null);
  };

  const handleClearAll = () => {
    setItems([]);
    setGlobalError(null);
    setBundleResult(null);
  };

  const handleGeneratePassword = () => {
    const generated = generateStrongPassword(20);
    setPassword(generated);
    setConfirmPassword(generated);
    setShowPassword(true);
    setCopiedPassword(false);
  };

  const handleCopyPassword = async () => {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    } catch {
      // Clipboard API may be blocked in some contexts; ignore silently
    }
  };

  const handleProcess = async () => {
    if (!canSubmit) return;
    setIsProcessing(true);
    setGlobalError(null);
    setBundleResult(null);

    try {
      if (mode === 'protect') {
        if (bundleAsZip && items.length > 1) {
          const zip = new JSZip();
          for (const item of items) {
            zip.file(item.file.name, item.bytes);
          }
          const zipBytes = await zip.generateAsync({
            type: 'uint8array',
            compression: 'DEFLATE',
            compressionOptions: { level: 6 },
          });
          const encryptedBundle = await encryptFile(zipBytes, password, {
            name: 'protected-files.zip',
            mimeType: 'application/zip',
          });
          setBundleResult({
            bytes: encryptedBundle,
            name: 'protected-files.zip.enc',
          });
          setItems((prev) =>
            prev.map((item) => ({
              ...item,
              outputBytes: undefined,
              outputName: undefined,
              error: undefined,
            }))
          );
          return;
        }

        const updated: QueuedFile[] = [];
        for (const item of items) {
          try {
            const encrypted = await encryptFile(item.bytes, password, {
              name: item.file.name,
              mimeType: item.file.type || 'application/octet-stream',
            });
            updated.push({
              ...item,
              outputBytes: encrypted,
              outputName: buildEncryptedFilename(item.file.name),
              outputMimeType: 'application/octet-stream',
              error: undefined,
            });
          } catch (err) {
            updated.push({
              ...item,
              error: err instanceof Error ? err.message : 'Encryption failed.',
            });
          }
        }
        setItems(updated);
      } else {
        const updated: QueuedFile[] = [];
        for (const item of items) {
          try {
            const decrypted = await decryptFile(item.bytes, password);
            updated.push({
              ...item,
              outputBytes: decrypted.bytes,
              outputName: decrypted.name,
              outputMimeType: decrypted.mimeType,
              error: undefined,
            });
          } catch (err) {
            updated.push({
              ...item,
              outputBytes: undefined,
              outputName: undefined,
              error: err instanceof Error ? err.message : 'Decryption failed.',
            });
          }
        }
        setItems(updated);
      }
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'An unexpected error occurred.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const processedItems = items.filter((item) => item.outputBytes && item.outputName);
  const allLoadedAreEncrypted =
    items.length > 0 && items.every((item) => item.isEncryptedFormat);

  const handleDownloadAllZip = async () => {
    if (processedItems.length === 0) return;
    const zip = new JSZip();
    for (const item of processedItems) {
      if (item.outputBytes && item.outputName) {
        zip.file(item.outputName, item.outputBytes);
      }
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    downloadFile(
      bytes,
      mode === 'protect' ? 'protected-files.zip' : 'unlocked-files.zip',
      'application/zip'
    );
  };

  return (
    <div className="space-y-6">
      {/* Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-2 rounded-2xl border border-border/80 bg-card shadow-sm">
        <div className="grid grid-cols-2 gap-2 flex-1">
          <button
            type="button"
            onClick={() => handleModeChange('protect')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${
              mode === 'protect'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
            }`}
          >
            <Lock className="h-4 w-4" />
            <span>Encrypt Files</span>
          </button>
          <button
            type="button"
            onClick={() => handleModeChange('unlock')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${
              mode === 'unlock'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
            }`}
          >
            <Unlock className="h-4 w-4" />
            <span>Decrypt Files</span>
          </button>
        </div>
      </div>

      {/* Auto-detect hint if encrypted files are dropped in Protect mode */}
      {mode === 'protect' && allLoadedAreEncrypted && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold text-foreground">
                Encrypted file(s) detected
              </p>
              <p className="text-xs text-muted-foreground">
                These files appear to already be password-protected. Did you want to unlock them instead?
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleModeChange('unlock')}
            className="px-3.5 py-2 rounded-xl bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 transition-colors shrink-0"
          >
            Switch to Unlock Mode
          </button>
        </div>
      )}

      {/* Dropzone */}
      <FileDropzone
        onFilesSelected={handleFilesSelected}
        accept={mode === 'unlock' ? '.enc,*' : '*'}
        multiple={true}
        title={
          mode === 'protect'
            ? 'Drop any files here to encrypt'
            : 'Drop .enc files here to decrypt'
        }
        subtitle={
          mode === 'protect'
            ? 'Supports PDFs, images, documents, archives, or any file type — encrypted locally with AES-256-GCM'
            : 'Restores the exact original filename, type, and contents when unlocked'
        }
      />

      {globalError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 flex items-start gap-3 text-sm text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
          <span>{globalError}</span>
        </div>
      )}

      {/* Password & Options Card */}
      {items.length > 0 && (
        <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">
                {mode === 'protect' ? 'Set Protection Password' : 'Enter File Password'}
              </h2>
              <p className="text-xs text-muted-foreground">
                {mode === 'protect'
                  ? 'Used to derive a 256-bit AES key via PBKDF2-SHA256 (600,000 iterations).'
                  : 'Enter the password that was used when these file(s) were protected.'}
              </p>
            </div>

            {mode === 'protect' && (
              <button
                type="button"
                onClick={handleGeneratePassword}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border/80 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5 text-primary" />
                <span>Generate Strong Password</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Password field */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-foreground">
                Password
              </label>
              <div className="relative flex items-center">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canSubmit) {
                      handleProcess();
                    }
                  }}
                  placeholder={
                    mode === 'protect' ? 'Enter a strong password' : 'Enter password to unlock'
                  }
                  className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 pr-20 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                <div className="absolute right-2 flex items-center gap-1">
                  {password && (
                    <button
                      type="button"
                      onClick={handleCopyPassword}
                      title="Copy password"
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      {copiedPassword ? (
                        <Check className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Strength meter in Protect mode */}
              {mode === 'protect' && password.length > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((level) => (
                      <div
                        key={level}
                        className={`h-1.5 rounded-full transition-colors ${
                          strength.score >= level ? strength.colorClass : 'bg-muted'
                        }`}
                      />
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Strength:{' '}
                    <span className="font-semibold text-foreground">{strength.label}</span>
                  </p>
                </div>
              )}
            </div>

            {/* Confirm Password in Protect mode */}
            {mode === 'protect' && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-foreground">
                  Confirm Password
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canSubmit) {
                      handleProcess();
                    }
                  }}
                  placeholder="Re-enter password"
                  className={`w-full rounded-xl border bg-background px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 ${
                    passwordsMatch
                      ? 'border-border focus:ring-primary/40'
                      : 'border-destructive focus:ring-destructive/40'
                  }`}
                />
                {!passwordsMatch && (
                  <p className="text-[11px] text-destructive font-medium">
                    Passwords do not match.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Bundle option when protecting multiple files */}
          {mode === 'protect' && items.length > 1 && (
            <label className="flex items-center gap-2.5 text-xs text-muted-foreground cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={bundleAsZip}
                onChange={(e) => {
                  setBundleAsZip(e.target.checked);
                  setBundleResult(null);
                }}
                className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
              />
              <span>
                Bundle all {items.length} files into a single encrypted archive (
                <code className="font-mono text-foreground">protected-files.zip.enc</code>)
              </span>
            </label>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/60">
            <button
              type="button"
              onClick={handleClearAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border/80 bg-background hover:bg-muted text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear All ({items.length})</span>
            </button>

            <div className="flex flex-wrap items-center gap-2.5">
              {processedItems.length > 1 && (
                <button
                  type="button"
                  onClick={handleDownloadAllZip}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors"
                >
                  <Archive className="h-4 w-4 text-primary" />
                  <span>Download All (ZIP)</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleProcess}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold shadow-sm shadow-primary/25 hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{mode === 'protect' ? 'Encrypting...' : 'Unlocking...'}</span>
                  </>
                ) : mode === 'protect' ? (
                  <>
                    <Lock className="h-4 w-4" />
                    <span>
                      {bundleAsZip && items.length > 1
                        ? 'Encrypt Bundle'
                        : `Encrypt ${items.length} File${items.length > 1 ? 's' : ''}`}
                    </span>
                  </>
                ) : (
                  <>
                    <Unlock className="h-4 w-4" />
                    <span>
                      Decrypt {items.length} File{items.length > 1 ? 's' : ''}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Encrypted Bundle Download Card */}
      {bundleResult && (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 text-emerald-500 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-foreground">
                Encrypted archive ready: {bundleResult.name}
              </p>
              <p className="text-xs text-muted-foreground">
                Size: {formatBytes(bundleResult.bytes.byteLength)} • Contains {items.length}{' '}
                files
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              downloadFile(
                bundleResult.bytes,
                bundleResult.name,
                'application/octet-stream'
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition-colors shrink-0"
          >
            <Download className="h-4 w-4" />
            <span>Download Protected Bundle</span>
          </button>
        </div>
      )}

      {/* File List */}
      {items.length > 0 && (
        <div className="space-y-3">
          {items.map((item) => {
            const isDone = Boolean(item.outputBytes && item.outputName);
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-border/80 bg-card p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2.5 rounded-xl bg-primary/10 text-primary shrink-0">
                    <FileIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {item.file.name}
                      </p>
                      <span className="text-[11px] font-mono text-muted-foreground">
                        {formatBytes(item.bytes.byteLength)}
                      </span>
                      {item.isEncryptedFormat && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                          .enc
                        </span>
                      )}
                    </div>

                    {isDone && item.outputName && item.outputBytes && (
                      <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          Ready: <strong>{item.outputName}</strong> (
                          {formatBytes(item.outputBytes.byteLength)})
                        </span>
                      </p>
                    )}

                    {item.error && (
                      <p className="mt-1 text-xs text-destructive flex items-center gap-1.5">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{item.error}</span>
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  {isDone && item.outputBytes && item.outputName && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadFile(
                          item.outputBytes!,
                          item.outputName!,
                          item.outputMimeType || 'application/octet-stream'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleRemoveItem(item.id)}
                    title="Remove file"
                    className="p-2 rounded-xl border border-border/80 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Security Info Footer */}
      <div className="rounded-2xl border border-border/80 bg-card/60 p-4 flex items-start gap-3 text-xs text-muted-foreground">
        <ShieldCheck className="h-5 w-5 text-emerald-500 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-foreground">
            Client-Side Zero-Knowledge Encryption
          </p>
          <p>
            Files are encrypted and decrypted entirely inside your browser using the Web Crypto
            API (<strong>AES-256-GCM</strong> with <strong>PBKDF2-SHA256</strong>, 600,000
            iterations). Original filenames and MIME types are encrypted inside the payload.
            Passwords are never stored or transmitted — if you lose your password, the file
            cannot be recovered.
          </p>
        </div>
      </div>
    </div>
  );
}
