import { useState } from 'react';
import JSZip from 'jszip';
import {
  FileWarning,
  ShieldCheck,
  Download,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Archive,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { FileDropzone } from '../../components/shared/FileDropzone';
import { downloadFile, formatBytes } from '../../lib/pdfUtils';
import {
  inspectFileMetadata,
  stripFileMetadata,
  type CanvasReencodeFn,
  type MetadataInspectionResult,
} from '../../lib/metadataUtils';

interface FileItem {
  id: string;
  file: File;
  bytes: Uint8Array;
  inspection: MetadataInspectionResult;
  cleanedBytes?: Uint8Array;
  outputMimeType?: string;
  removedCount?: number;
  method?: 'lossless' | 're-encode';
  error?: string;
  expanded: boolean;
}

const canvasReencode: CanvasReencodeFn = async (bytes, mimeType) => {
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image for metadata stripping.'));
      el.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get 2D canvas context.');
    ctx.drawImage(img, 0, 0);

    const outMime = mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('Failed to encode clean image.'))),
        outMime,
        0.95
      );
    });

    return {
      bytes: new Uint8Array(await outBlob.arrayBuffer()),
      mimeType: outMime,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
};

function buildCleanFilename(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return `${name}-clean`;
  return `${name.slice(0, dotIdx)}-clean${name.slice(dotIdx)}`;
}

export default function MetadataRemover() {
  const [items, setItems] = useState<FileItem[]>([]);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    setIsInspecting(true);
    setGlobalError(null);

    try {
      const loaded: FileItem[] = [];
      for (const file of files) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const inspection = await inspectFileMetadata(bytes, file.name, file.type);
        loaded.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          bytes,
          inspection,
          expanded: inspection.entries.length > 0,
        });
      }
      setItems(prev => [...prev, ...loaded]);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to inspect one or more files.');
    } finally {
      setIsInspecting(false);
    }
  };

  const handleStripSingle = async (id: string) => {
    const target = items.find(i => i.id === id);
    if (!target || !target.inspection.supported) return;

    try {
      const res = await stripFileMetadata(
        target.bytes,
        target.file.name,
        target.file.type,
        canvasReencode
      );
      setItems(prev =>
        prev.map(i =>
          i.id === id
            ? {
                ...i,
                cleanedBytes: res.cleanedBytes,
                outputMimeType: res.outputMimeType,
                removedCount: res.removedCount,
                method: res.method,
                error: undefined,
              }
            : i
        )
      );
    } catch (err: any) {
      setItems(prev =>
        prev.map(i =>
          i.id === id ? { ...i, error: err?.message || 'Failed to strip metadata.' } : i
        )
      );
    }
  };

  const handleStripAll = async () => {
    setIsProcessing(true);
    setGlobalError(null);

    try {
      const updated = await Promise.all(
        items.map(async item => {
          if (!item.inspection.supported || item.cleanedBytes) return item;
          try {
            const res = await stripFileMetadata(
              item.bytes,
              item.file.name,
              item.file.type,
              canvasReencode
            );
            return {
              ...item,
              cleanedBytes: res.cleanedBytes,
              outputMimeType: res.outputMimeType,
              removedCount: res.removedCount,
              method: res.method,
              error: undefined,
            };
          } catch (err: any) {
            return { ...item, error: err?.message || 'Failed to strip metadata.' };
          }
        })
      );
      setItems(updated);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadSingle = (item: FileItem) => {
    if (!item.cleanedBytes) return;
    downloadFile(
      item.cleanedBytes,
      buildCleanFilename(item.file.name),
      item.outputMimeType || item.file.type || 'application/octet-stream'
    );
  };

  const handleDownloadAllZip = async () => {
    const cleanedItems = items.filter(i => i.cleanedBytes);
    if (cleanedItems.length === 0) return;

    if (cleanedItems.length === 1) {
      handleDownloadSingle(cleanedItems[0]);
      return;
    }

    const zip = new JSZip();
    for (const item of cleanedItems) {
      zip.file(buildCleanFilename(item.file.name), item.cleanedBytes!);
    }
    const zipBytes = await zip.generateAsync({ type: 'uint8array' });
    downloadFile(zipBytes, 'cleaned-files.zip', 'application/zip');
  };

  const removeItem = (id: string) => {
    setItems(prev => prev.filter(i => i.id !== id));
  };

  const toggleExpand = (id: string) => {
    setItems(prev => prev.map(i => (i.id === id ? { ...i, expanded: !i.expanded } : i)));
  };

  const supportedPendingCount = items.filter(i => i.inspection.supported && !i.cleanedBytes).length;
  const cleanedCount = items.filter(i => Boolean(i.cleanedBytes)).length;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {globalError && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{globalError}</span>
        </div>
      )}

      <FileDropzone
        onFilesSelected={handleFilesSelected}
        accept=".pdf,.jpg,.jpeg,.png,.webp,.svg,.gif,.bmp,.avif,.ico,.docx,.xlsx,.pptx,.odt,.ods,.odp,image/*,application/pdf"
        multiple={true}
        title={items.length === 0 ? 'Drop files to inspect & remove metadata' : 'Add more files'}
        subtitle="Supports PDF, JPEG, PNG, WebP, SVG, and Office documents (DOCX, XLSX, PPTX, ODT) — 100% in your browser."
      />

      {isInspecting && (
        <div className="flex items-center justify-center py-6 gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span>Inspecting file metadata...</span>
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-4">
          {/* Batch Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl border border-border/80 bg-card">
            <div className="text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">{items.length}</span> file
              {items.length === 1 ? '' : 's'} loaded •{' '}
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                {cleanedCount}
              </span>{' '}
              cleaned
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setItems([])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-medium transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear All</span>
              </button>

              <button
                onClick={handleStripAll}
                disabled={isProcessing || supportedPendingCount === 0}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-primary text-primary-foreground text-xs font-semibold shadow-sm hover:bg-primary/90 disabled:opacity-40 transition-colors"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Stripping...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Remove All Metadata</span>
                  </>
                )}
              </button>

              {cleanedCount > 0 && (
                <button
                  onClick={handleDownloadAllZip}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold shadow-sm hover:bg-emerald-700 transition-colors"
                >
                  {cleanedCount > 1 ? (
                    <>
                      <Archive className="h-3.5 w-3.5" />
                      <span>Download All (ZIP)</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
                      <span>Download Clean File</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* File Cards */}
          <div className="space-y-3">
            {items.map(item => {
              const { inspection } = item;
              const isCleaned = Boolean(item.cleanedBytes);
              const bytesSaved = item.cleanedBytes
                ? Math.max(0, item.bytes.byteLength - item.cleanedBytes.byteLength)
                : 0;

              return (
                <div
                  key={item.id}
                  className="rounded-2xl border border-border/80 bg-card p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-foreground truncate max-w-xs sm:max-w-md">
                          {item.file.name}
                        </span>
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                          {inspection.formatLabel}
                        </span>
                        {inspection.supported && inspection.lossless && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                            Lossless
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                        <span>{formatBytes(item.bytes.byteLength)}</span>
                        {inspection.supported ? (
                          inspection.entries.length > 0 ? (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                              <FileWarning className="h-3.5 w-3.5" />
                              {inspection.entries.length} metadata item
                              {inspection.entries.length === 1 ? '' : 's'} detected
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                              <ShieldCheck className="h-3.5 w-3.5" />
                              No common metadata found
                            </span>
                          )
                        ) : (
                          <span className="text-destructive">Unsupported file format</span>
                        )}

                        {isCleaned && (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Cleaned ({formatBytes(item.cleanedBytes!.byteLength)}
                            {bytesSaved > 0 ? `, -${formatBytes(bytesSaved)}` : ''})
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {inspection.entries.length > 0 && (
                        <button
                          onClick={() => toggleExpand(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-border hover:bg-muted text-xs font-medium text-muted-foreground"
                        >
                          <span>{item.expanded ? 'Hide' : 'Inspect'}</span>
                          {item.expanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}

                      {inspection.supported && !isCleaned && (
                        <button
                          onClick={() => handleStripSingle(item.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>Strip</span>
                        </button>
                      )}

                      {isCleaned && (
                        <button
                          onClick={() => handleDownloadSingle(item)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Download</span>
                        </button>
                      )}

                      <button
                        onClick={() => removeItem(item.id)}
                        className="p-1.5 rounded-xl border border-border hover:bg-destructive/10 hover:text-destructive text-muted-foreground transition-colors"
                        title="Remove file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {item.error && (
                    <div className="text-xs text-destructive bg-destructive/10 px-3 py-2 rounded-lg">
                      {item.error}
                    </div>
                  )}

                  {item.expanded && inspection.entries.length > 0 && (
                    <div className="rounded-xl border border-border/60 bg-muted/30 overflow-hidden">
                      <div className="divide-y divide-border/50 text-xs">
                        {inspection.entries.map((entry, idx) => (
                          <div
                            key={`${entry.key}_${idx}`}
                            className="grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-3 px-3 py-2"
                          >
                            <div className="sm:col-span-4 font-medium text-foreground truncate">
                              {entry.key}
                            </div>
                            <div className="sm:col-span-6 font-mono text-[11px] text-muted-foreground break-all">
                              {entry.value}
                            </div>
                            <div className="sm:col-span-2 sm:text-right">
                              <span className="inline-block text-[10px] px-1.5 py-0.5 rounded bg-background border border-border text-muted-foreground">
                                {entry.category}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
