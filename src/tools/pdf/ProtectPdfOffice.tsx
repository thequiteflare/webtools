import { useState } from 'react';
import JSZip from 'jszip';
import {
  KeyRound,
  Eye,
  EyeOff,
  Copy,
  Check,
  Download,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Archive,
  FileText,
  Lock,
} from 'lucide-react';
import { FileDropzone } from '../../components/shared/FileDropzone';
import { downloadFile, formatBytes } from '../../lib/pdfUtils';
import {
  evaluatePasswordStrength,
  generateStrongPassword,
} from '../../lib/fileCrypto';
import { passwordProtectPdf } from '../../lib/pdfEncrypt';
import { passwordProtectOffice } from '../../lib/officeEncrypt';
import { passwordProtectOdf } from '../../lib/odfEncrypt';

type DocKind = 'pdf' | 'office' | 'odf' | 'unsupported';

interface DocItem {
  id: string;
  file: File;
  bytes: Uint8Array;
  kind: DocKind;
  outputBytes?: Uint8Array;
  outputName?: string;
  error?: string;
}

function detectDocKind(filename: string): DocKind {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (
    lower.endsWith('.docx') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.pptx')
  ) {
    return 'office';
  }
  if (
    lower.endsWith('.odt') ||
    lower.endsWith('.ods') ||
    lower.endsWith('.odp')
  ) {
    return 'odf';
  }
  return 'unsupported';
}

function buildProtectedFilename(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return `${name}-protected`;
  return `${name.slice(0, dotIdx)}-protected${name.slice(dotIdx)}`;
}

export default function ProtectPdfOffice() {
  const [items, setItems] = useState<DocItem[]>([]);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);

  // PDF permission flags
  const [allowPrinting, setAllowPrinting] = useState(true);
  const [allowCopying, setAllowCopying] = useState(true);
  const [allowModifying, setAllowModifying] = useState(false);
  const [allowAnnotating, setAllowAnnotating] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const strength = evaluatePasswordStrength(password);
  const passwordsMatch =
    confirmPassword.length === 0 || password === confirmPassword;
  const hasSupportedFiles = items.some((i) => i.kind !== 'unsupported');
  const hasPdfFiles = items.some((i) => i.kind === 'pdf');
  const canSubmit =
    hasSupportedFiles &&
    password.length > 0 &&
    confirmPassword.length > 0 &&
    password === confirmPassword &&
    !isProcessing;

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    setGlobalError(null);

    try {
      const loaded: DocItem[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const kind = detectDocKind(file.name);
        loaded.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          bytes,
          kind,
          error:
            kind === 'unsupported'
              ? 'Unsupported format. Please select .pdf, .docx, .xlsx, .pptx, .odt, .ods, or .odp files.'
              : undefined,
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
  };

  const handleClearAll = () => {
    setItems([]);
    setGlobalError(null);
  };

  const handleGeneratePassword = () => {
    const generated = generateStrongPassword(16);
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
      // Clipboard may be unavailable
    }
  };

  const handleProtect = async () => {
    if (!canSubmit) return;
    setIsProcessing(true);
    setGlobalError(null);

    try {
      const updated: DocItem[] = [];
      for (const item of items) {
        if (item.kind === 'unsupported') {
          updated.push(item);
          continue;
        }
        try {
          const protectedBytes =
            item.kind === 'pdf'
              ? await passwordProtectPdf(item.bytes, {
                  userPassword: password,
                  ownerPassword: ownerPassword || password,
                  allowPrinting,
                  allowCopying,
                  allowModifying,
                  allowAnnotating,
                })
              : item.kind === 'office'
                ? await passwordProtectOffice(item.bytes, password)
                : await passwordProtectOdf(item.bytes, password);

          updated.push({
            ...item,
            outputBytes: protectedBytes,
            outputName: buildProtectedFilename(item.file.name),
            error: undefined,
          });
        } catch (err) {
          updated.push({
            ...item,
            outputBytes: undefined,
            outputName: undefined,
            error:
              err instanceof Error ? err.message : 'Failed to protect document.',
          });
        }
      }
      setItems(updated);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'An unexpected error occurred.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const protectedItems = items.filter((i) => i.outputBytes && i.outputName);

  const handleDownloadAllZip = async () => {
    if (protectedItems.length === 0) return;
    const zip = new JSZip();
    for (const item of protectedItems) {
      if (item.outputBytes && item.outputName) {
        zip.file(item.outputName, item.outputBytes);
      }
    }
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    downloadFile(bytes, 'protected-documents.zip', 'application/zip');
  };

  return (
    <div className="space-y-6">
      {/* Dropzone */}
      <FileDropzone
        onFilesSelected={handleFilesSelected}
        accept=".pdf,.docx,.xlsx,.pptx,.odt,.ods,.odp"
        multiple={true}
        title="Drop PDF, MS Office, or LibreOffice files here to password-protect"
        subtitle="Supports .pdf, .docx, .xlsx, .pptx, .odt, .ods, and .odp — opens natively in standard viewers"
      />

      {globalError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 flex items-start gap-3 text-sm text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
          <span>{globalError}</span>
        </div>
      )}

      {/* Password & Permissions Card */}
      {items.length > 0 && (
        <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">
                Document Password & Permissions
              </h2>
              <p className="text-xs text-muted-foreground">
                Readers will be prompted for this password when opening the document.
              </p>
            </div>

            <button
              type="button"
              onClick={handleGeneratePassword}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border/80 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-colors"
            >
              <KeyRound className="h-3.5 w-3.5 text-primary" />
              <span>Generate Strong Password</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Open Password */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-foreground">
                Document Open Password
              </label>
              <div className="relative flex items-center">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canSubmit) handleProtect();
                  }}
                  placeholder="Enter password to open document"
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

              {password.length > 0 && (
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
                    <span className="font-semibold text-foreground">
                      {strength.label}
                    </span>
                  </p>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-foreground">
                Confirm Password
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canSubmit) handleProtect();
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
          </div>

          {/* PDF-specific permissions & optional owner password */}
          {hasPdfFiles && (
            <div className="rounded-xl border border-border/70 bg-muted/30 p-4 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                    PDF Permissions & Owner Password
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Control what readers can do after unlocking the PDF.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowPrinting}
                    onChange={(e) => setAllowPrinting(e.target.checked)}
                    className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                  />
                  <span>Allow Printing</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowCopying}
                    onChange={(e) => setAllowCopying(e.target.checked)}
                    className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                  />
                  <span>Allow Copying Text</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowModifying}
                    onChange={(e) => setAllowModifying(e.target.checked)}
                    className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                  />
                  <span>Allow Modifying</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowAnnotating}
                    onChange={(e) => setAllowAnnotating(e.target.checked)}
                    className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                  />
                  <span>Allow Annotations</span>
                </label>
              </div>

              <div className="space-y-1.5 max-w-md">
                <label className="block text-xs font-semibold text-foreground">
                  Owner / Permissions Password{' '}
                  <span className="font-normal text-muted-foreground">(optional)</span>
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  placeholder="Defaults to document open password if blank"
                  className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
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
              {protectedItems.length > 1 && (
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
                onClick={handleProtect}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold shadow-sm shadow-primary/25 hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Protecting...</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-4 w-4" />
                    <span>
                      Protect {items.length} Document{items.length > 1 ? 's' : ''}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Document List */}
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
                    <FileText className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {item.file.name}
                      </p>
                      <span className="text-[11px] font-mono text-muted-foreground">
                        {formatBytes(item.bytes.byteLength)}
                      </span>
                      <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                        {item.kind === 'pdf'
                          ? 'PDF (AES-128)'
                          : item.kind === 'office'
                            ? 'OOXML (AES-256)'
                            : item.kind === 'odf'
                              ? 'OpenDocument (AES-256)'
                              : 'Unsupported'}
                      </span>
                    </div>

                    {isDone && item.outputName && item.outputBytes && (
                      <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          Protected: <strong>{item.outputName}</strong> (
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
                          item.kind === 'pdf'
                            ? 'application/pdf'
                            : 'application/octet-stream'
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
            Native PDF & Office Standard Encryption
          </p>
          <p>
            <strong>PDFs</strong> are protected using ISO 32000-1 Standard Security
            Handler (AES-128) and open natively in Chrome, Adobe Acrobat, Preview, and
            other PDF readers. <strong>MS Office (.docx, .xlsx, .pptx)</strong> files use
            Microsoft ECMA-376 Agile Encryption (AES-256-CBC + SHA-512), and{' '}
            <strong>LibreOffice / OpenDocument (.odt, .ods, .odp)</strong> files use
            OASIS ODF 1.2 encryption (AES-256-CBC + PBKDF2). Everything runs 100% locally
            in your browser.
          </p>
        </div>
      </div>
    </div>
  );
}
