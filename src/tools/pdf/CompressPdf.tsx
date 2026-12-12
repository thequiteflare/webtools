import { useState } from 'react';
import { PDFDocument } from 'pdf-lib';
import {
  Download,
  Trash2,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Plus,
  HardDrive,
  FileText,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { FileDropzone } from '../../components/shared/FileDropzone';
import { downloadFile, formatBytes } from '../../lib/pdfUtils';
import { downloadZip } from '../../lib/imageUtils';
import {
  compressPdfToTargetSize,
  type PdfCompressionProgress,
  type PdfCompressionResult,
} from '../../lib/pdfCompression';

interface PdfItem {
  id: string;
  file: File;
  pageCount: number;
  origSize: number;
  result?: PdfCompressionResult;
}

type SizeUnit = 'KB' | 'MB';

const SIZE_PRESETS: { val: number; unit: SizeUnit }[] = [
  { val: 100, unit: 'KB' },
  { val: 250, unit: 'KB' },
  { val: 500, unit: 'KB' },
  { val: 1, unit: 'MB' },
  { val: 2, unit: 'MB' },
];

export default function CompressPdf() {
  const [pdfs, setPdfs] = useState<PdfItem[]>([]);
  const [targetSizeValue, setTargetSizeValue] = useState<number>(500);
  const [targetSizeUnit, setTargetSizeUnit] = useState<SizeUnit>('KB');
  const [preserveTextIfFits, setPreserveTextIfFits] = useState<boolean>(true);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const calculateTargetBytes = (val = targetSizeValue, unit = targetSizeUnit): number => {
    const safeVal = Number.isFinite(val) && val > 0 ? val : 1;
    return unit === 'MB' ? Math.round(safeVal * 1024 * 1024) : Math.round(safeVal * 1024);
  };

  const handleFilesSelected = async (files: File[]) => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const parsedItems: PdfItem[] = [];

      for (const file of files) {
        if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
          continue;
        }

        try {
          const buffer = await file.arrayBuffer();
          const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
          parsedItems.push({
            id: `${file.name}-${Date.now()}-${Math.random()}`,
            file,
            pageCount: pdfDoc.getPageCount(),
            origSize: file.size,
          });
        } catch {
          console.warn(`Failed to inspect ${file.name}`);
        }
      }

      if (parsedItems.length === 0) {
        setError('No valid, unencrypted PDF files were detected.');
      } else {
        setPdfs(prev => [...prev, ...parsedItems]);
      }
    } catch {
      setError('An error occurred while loading the PDF files.');
    } finally {
      setIsLoading(false);
    }
  };

  const removePdf = (id: string) => {
    setPdfs(prev => prev.filter(item => item.id !== id));
  };

  const clearAll = () => {
    setPdfs([]);
    setError(null);
    setSuccess(null);
    setProgressText('');
  };

  const resetResults = () => {
    setPdfs(prev => prev.map(item => ({ ...item, result: undefined })));
    setSuccess(null);
  };

  const formatProgress = (fileName: string, p: PdfCompressionProgress): string => {
    if (p.stage === 'lossless') {
      return `Checking lossless optimization for ${fileName}...`;
    }
    if (p.stage === 'rendering') {
      return `Rendering ${fileName} (Pass ${p.pass}/${p.totalPasses}, Page ${p.currentPage}/${p.totalPages})...`;
    }
    return `Tuning compression for ${fileName} (Pass ${p.pass}/${p.totalPasses})...`;
  };

  const buildOutputFilename = (originalName: string): string => {
    const baseName = originalName.replace(/\.pdf$/i, '');
    return `${baseName}-under-${targetSizeValue}${targetSizeUnit}.pdf`;
  };

  const compressItem = async (item: PdfItem): Promise<PdfCompressionResult> => {
    const targetBytes = calculateTargetBytes();
    const buffer = await item.file.arrayBuffer();
    return compressPdfToTargetSize(buffer, targetBytes, {
      preserveTextIfFits,
      onProgress: p => setProgressText(formatProgress(item.file.name, p)),
    });
  };

  const handleCompressAll = async () => {
    if (pdfs.length === 0) return;

    setIsProcessing(true);
    setError(null);
    setSuccess(null);

    try {
      const updated: PdfItem[] = [];
      for (const item of pdfs) {
        const result = await compressItem(item);
        updated.push({ ...item, result });
      }
      setPdfs(updated);

      const metCount = updated.filter(item => item.result?.metTarget).length;
      if (metCount === updated.length) {
        setSuccess(
          updated.length === 1
            ? `Compressed to ${formatBytes(updated[0].result!.compressedSize)} (under ${targetSizeValue} ${targetSizeUnit}).`
            : `All ${updated.length} PDFs compressed under ${targetSizeValue} ${targetSizeUnit}.`
        );
      } else {
        setSuccess(
          `Compression complete. ${metCount} of ${updated.length} PDFs met the ${targetSizeValue} ${targetSizeUnit} target; others were reduced to their smallest achievable size.`
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to compress PDF.');
    } finally {
      setIsProcessing(false);
      setProgressText('');
    }
  };

  const handleDownloadSingle = async (item: PdfItem) => {
    setIsProcessing(true);
    setError(null);
    try {
      let result = item.result;
      if (!result) {
        result = await compressItem(item);
        setPdfs(prev => prev.map(p => (p.id === item.id ? { ...p, result } : p)));
      }
      downloadFile(result.bytes, buildOutputFilename(item.file.name), 'application/pdf');
    } catch (err: any) {
      setError(err?.message || 'Failed to compress and download PDF.');
    } finally {
      setIsProcessing(false);
      setProgressText('');
    }
  };

  const handleDownloadAll = async () => {
    if (pdfs.length === 0) return;
    setIsProcessing(true);
    setError(null);

    try {
      if (pdfs.length === 1) {
        await handleDownloadSingle(pdfs[0]);
        return;
      }

      const updated: PdfItem[] = [];
      const zipEntries: { name: string; blob: Blob }[] = [];

      for (const item of pdfs) {
        const result = item.result ?? (await compressItem(item));
        updated.push({ ...item, result });
        zipEntries.push({
          name: buildOutputFilename(item.file.name),
          blob: new Blob([result.bytes as BlobPart], { type: 'application/pdf' }),
        });
      }

      setPdfs(updated);
      await downloadZip(zipEntries, 'compressed-pdfs.zip');
      setSuccess('All compressed PDFs downloaded as ZIP.');
    } catch (err: any) {
      setError(err?.message || 'Failed to export compressed PDFs.');
    } finally {
      setIsProcessing(false);
      setProgressText('');
    }
  };

  const allCompressed = pdfs.length > 0 && pdfs.every(p => p.result !== undefined);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {error && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-sm">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {/* Upload Dropzone */}
      {pdfs.length === 0 ? (
        <FileDropzone
          accept=".pdf,application/pdf"
          multiple={true}
          onFilesSelected={handleFilesSelected}
          title="Drop PDF files here to compress"
          subtitle="Supports single or batch PDFs. Everything runs 100% locally in your browser."
        />
      ) : (
        <div className="space-y-6">
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-2xl border border-border/80 bg-card shadow-sm">
            <div className="flex items-center gap-3">
              <label
                tabIndex={0}
                role="button"
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.currentTarget.querySelector('input')?.click();
                  }
                }}
                className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-secondary hover:bg-secondary/80 text-xs font-semibold text-secondary-foreground transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add More PDFs</span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={e => e.target.files && handleFilesSelected(Array.from(e.target.files))}
                />
              </label>

              <button
                type="button"
                onClick={clearAll}
                disabled={isProcessing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Clear All</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCompressAll}
                disabled={isProcessing || isLoading}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground font-semibold text-xs shadow-sm hover:bg-primary/90 transition-all disabled:opacity-50"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Compressing...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {allCompressed
                        ? 'Re-compress'
                        : pdfs.length === 1
                          ? 'Compress PDF'
                          : `Compress All (${pdfs.length})`}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadAll}
                disabled={isProcessing || isLoading}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border bg-card hover:bg-muted text-foreground font-semibold text-xs transition-all disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                <span>{pdfs.length === 1 ? 'Download PDF' : 'Download All (ZIP)'}</span>
              </button>
            </div>
          </div>

          {isProcessing && progressText && (
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-primary/5 border border-primary/20 text-xs text-primary font-medium">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              <span className="truncate">{progressText}</span>
            </div>
          )}

          {/* Settings Panel */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 p-6 rounded-2xl border border-border/80 bg-card shadow-sm">
            {/* Target File Size Controls */}
            <div className="space-y-3">
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                <span>Target Max File Size</span>
              </label>

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  step={targetSizeUnit === 'MB' ? '0.1' : '10'}
                  value={targetSizeValue}
                  onChange={e => {
                    setTargetSizeValue(Math.max(1, Number(e.target.value)));
                    resetResults();
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-border bg-background text-xs font-mono font-bold"
                />

                <div className="grid grid-cols-2 gap-1 bg-muted/60 p-1 rounded-lg border border-border/60">
                  {(['KB', 'MB'] as SizeUnit[]).map(u => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => {
                        if (u === 'MB' && targetSizeUnit === 'KB') {
                          setTargetSizeValue(Number((targetSizeValue / 1024).toFixed(1)) || 1);
                        } else if (u === 'KB' && targetSizeUnit === 'MB') {
                          setTargetSizeValue(Math.round(targetSizeValue * 1024) || 500);
                        }
                        setTargetSizeUnit(u);
                        resetResults();
                      }}
                      className={`px-2.5 py-0.5 rounded text-[11px] font-bold transition-colors ${
                        targetSizeUnit === u
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {u}
                    </button>
                  ))}
                </div>
              </div>

              {/* Preset Pills */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {SIZE_PRESETS.map(preset => (
                  <button
                    key={`${preset.val}-${preset.unit}`}
                    type="button"
                    onClick={() => {
                      setTargetSizeValue(preset.val);
                      setTargetSizeUnit(preset.unit);
                      resetResults();
                    }}
                    className={`text-[11px] px-2.5 py-0.5 rounded-md border font-medium transition-colors ${
                      targetSizeValue === preset.val && targetSizeUnit === preset.unit
                        ? 'bg-primary/10 border-primary text-primary'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {preset.val} {preset.unit}
                  </button>
                ))}
              </div>
            </div>

            {/* Optimization Strategy Info */}
            <div className="space-y-3">
              <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5" />
                <span>Optimization Strategy</span>
              </label>

              <div className="p-3.5 rounded-xl bg-muted/40 border border-border/60 text-xs text-muted-foreground leading-relaxed space-y-2.5">
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Auto-Optimized Quality &amp; DPI</span>
                </div>
                <p className="text-[11px]">
                  Automatically tunes JPEG quality and page resolution via binary search to fit under{' '}
                  <strong className="text-foreground">
                    {targetSizeValue} {targetSizeUnit}
                  </strong>
                  .
                </p>

                <label className="flex items-center gap-2 pt-1 cursor-pointer select-none text-[11px] text-foreground font-medium">
                  <input
                    type="checkbox"
                    checked={preserveTextIfFits}
                    onChange={e => {
                      setPreserveTextIfFits(e.target.checked);
                      resetResults();
                    }}
                    className="rounded border-border accent-primary"
                  />
                  <span>Preserve selectable text when lossless optimization fits target</span>
                </label>
              </div>
            </div>
          </div>

          {/* PDF List */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {pdfs.map(item => {
              const res = item.result;
              const reductionPct = res
                ? Math.round(((item.origSize - res.compressedSize) / item.origSize) * 100)
                : null;

              return (
                <div
                  key={item.id}
                  className="relative rounded-2xl border border-border/80 bg-card p-4 flex flex-col justify-between space-y-3 hover:border-primary/50 transition-all"
                >
                  <div className="flex items-start gap-3">
                    <div className="h-12 w-12 rounded-xl border border-border/50 bg-primary/10 text-primary flex items-center justify-center shrink-0">
                      <FileText className="h-6 w-6" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-foreground truncate" title={item.file.name}>
                        {item.file.name}
                      </p>
                      <div className="text-[11px] text-muted-foreground font-mono mt-1 space-y-0.5">
                        <div>
                          {item.pageCount} {item.pageCount === 1 ? 'page' : 'pages'} &bull;{' '}
                          {formatBytes(item.origSize)}
                        </div>
                        {res ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span
                              className={`font-bold ${
                                res.metTarget
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              &rarr; {formatBytes(res.compressedSize)}
                            </span>
                            {reductionPct !== null && reductionPct > 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold">
                                -{reductionPct}%
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="text-primary font-bold">
                            Target: &le; {targetSizeValue} {targetSizeUnit}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {res && (
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground bg-muted/40 px-2.5 py-1.5 rounded-lg">
                      <span className="capitalize">
                        {res.method === 'lossless'
                          ? 'Lossless (text kept)'
                          : `Quality ${res.quality}% • ${Math.round(res.scale * 72)} DPI`}
                      </span>
                      <span
                        className={
                          res.metTarget
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400 font-semibold'
                        }
                      >
                        {res.metTarget ? 'Target met' : 'Min achieved'}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border/50">
                    <button
                      type="button"
                      onClick={() => removePdf(item.id)}
                      disabled={isProcessing}
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
                      title="Remove"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadSingle(item)}
                      disabled={isProcessing}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
