import { useState, useRef, useEffect, useCallback } from 'react';
import {
  EyeOff,
  SquareDashed,
  Type,
  Grid3x3,
  Square,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Undo2,
  Trash2,
  FileText,
  X,
  ShieldCheck,
  Upload,
  Info,
  Plus,
} from 'lucide-react';
import { FileDropzone } from '../../components/shared/FileDropzone';
import { pdfjsLib, downloadFile } from '../../lib/pdfUtils';
import {
  applyMasksToCanvas,
  exportMaskedPdf,
  mergeLineRects,
  textToMaskX,
  type MaskRegion,
  type MaskType,
} from '../../lib/pdfMasking';

type SelectionMode = 'area' | 'text';

const COLOR_PRESETS = [
  { label: 'Black', value: '#000000' },
  { label: 'White', value: '#ffffff' },
  { label: 'Slate', value: '#334155' },
  { label: 'Red', value: '#dc2626' },
];

const TEXT_BG_PRESETS = [
  { label: 'White', bg: '#ffffff', fg: '#0f172a' },
  { label: 'Light Gray', bg: '#f1f5f9', fg: '#0f172a' },
  { label: 'Black', bg: '#000000', fg: '#ffffff' },
];

function createMaskId(): string {
  return `mask_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function MaskPdf() {
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [pdfDocProxy, setPdfDocProxy] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasPageText, setHasPageText] = useState(true);

  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  // Tool controls
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('area');
  const [maskType, setMaskType] = useState<MaskType>('pixelate');
  const [pixelSize, setPixelSize] = useState(12);
  const [blockColor, setBlockColor] = useState('#000000');
  const [textBgColor, setTextBgColor] = useState('#ffffff');
  const [textFgColor, setTextFgColor] = useState('#0f172a');
  const [flattenAllPages, setFlattenAllPages] = useState(false);
  const [stripMetadata, setStripMetadata] = useState(true);

  // Placed masks
  const [masks, setMasks] = useState<MaskRegion[]>([]);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);

  // Area drawing state (percentages 0..100)
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const isDrawingBoxRef = useRef(false);
  const drawOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Mask dragging state
  const isDraggingMaskRef = useRef(false);
  const dragStartRef = useRef<{ mouseX: number; mouseY: number; origX: number; origY: number }>({
    mouseX: 0,
    mouseY: 0,
    origX: 0,
    origY: 0,
  });

  // Canvas & container refs
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [pageRenderVersion, setPageRenderVersion] = useState(0);

  const handleFileSelected = async (files: File[]) => {
    const file = files[0];
    if (!file) return;

    setIsLoading(true);
    setError(null);
    setSuccess(false);
    setSourceFile(file);
    setMasks([]);
    setSelectedMaskId(null);

    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      // Pass a copy to pdfjs so worker transfer doesn't detach our export buffer
      const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
      const proxy = await loadingTask.promise;

      setSourceBytes(bytes);
      setPdfDocProxy(proxy);
      setNumPages(proxy.numPages);
      setCurrentPage(1);
    } catch (err: any) {
      console.error(err);
      setError(err?.message || 'Could not load PDF document.');
      setSourceFile(null);
      setSourceBytes(null);
      setPdfDocProxy(null);
    } finally {
      setIsLoading(false);
    }
  };

  const resetTool = () => {
    setSourceFile(null);
    setSourceBytes(null);
    setPdfDocProxy(null);
    setNumPages(0);
    setCurrentPage(1);
    setMasks([]);
    setSelectedMaskId(null);
    setError(null);
    setSuccess(false);
  };

  // Render current PDF page onto offscreen baseCanvas + TextLayer
  useEffect(() => {
    let isCancelled = false;
    let activeTextLayer: pdfjsLib.TextLayer | null = null;

    async function renderCurrentPage() {
      if (!pdfDocProxy || !stageContainerRef.current || !displayCanvasRef.current) return;

      try {
        const page = await pdfDocProxy.getPage(currentPage);
        if (isCancelled) return;

        const containerWidth = Math.max(320, Math.min(stageContainerRef.current.clientWidth - 32, 760));
        const unscaledViewport = page.getViewport({ scale: 1 });
        const scale = containerWidth / unscaledViewport.width;
        const viewport = page.getViewport({ scale });

        // Prepare offscreen base canvas
        const baseCanvas = document.createElement('canvas');
        baseCanvas.width = Math.round(viewport.width);
        baseCanvas.height = Math.round(viewport.height);
        const baseCtx = baseCanvas.getContext('2d');
        if (!baseCtx) return;

        baseCtx.fillStyle = '#ffffff';
        baseCtx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);

        await page.render({
          canvas: baseCanvas,
          canvasContext: baseCtx,
          viewport,
        }).promise;

        if (isCancelled) return;
        baseCanvasRef.current = baseCanvas;

        // Size display canvas to match
        const displayCanvas = displayCanvasRef.current;
        if (displayCanvas) {
          displayCanvas.width = baseCanvas.width;
          displayCanvas.height = baseCanvas.height;
        }

        // Check if page has selectable text & render TextLayer
        const textContent = await page.getTextContent();
        if (isCancelled) return;
        setHasPageText(textContent.items.length > 0);

        const textLayerEl = textLayerRef.current;
        if (textLayerEl) {
          textLayerEl.innerHTML = '';
          textLayerEl.style.width = `${baseCanvas.width}px`;
          textLayerEl.style.height = `${baseCanvas.height}px`;
          textLayerEl.style.setProperty('--total-scale-factor', String(viewport.scale));

          activeTextLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayerEl,
            viewport,
          });
          await activeTextLayer.render();
        }

        if (!isCancelled) {
          setPageRenderVersion(v => v + 1);
        }
      } catch (err) {
        if (!isCancelled) {
          console.warn('Page render error:', err);
        }
      }
    }

    renderCurrentPage();
    return () => {
      isCancelled = true;
      activeTextLayer?.cancel();
    };
  }, [pdfDocProxy, currentPage]);

  // Composite baseCanvas + current page masks onto displayCanvas
  useEffect(() => {
    const base = baseCanvasRef.current;
    const display = displayCanvasRef.current;
    if (!base || !display) return;

    const ctx = display.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, display.width, display.height);
    ctx.drawImage(base, 0, 0);

    const pageMasks = masks.filter(m => m.pageNumber === currentPage);
    applyMasksToCanvas(display, pageMasks);
  }, [masks, currentPage, pageRenderVersion]);

  const buildMaskFromCurrentSettings = useCallback(
    (
      coords: { x: number; y: number; width: number; height: number },
      xText = ''
    ): MaskRegion => ({
      id: createMaskId(),
      pageNumber: currentPage,
      type: maskType,
      x: coords.x,
      y: coords.y,
      width: coords.width,
      height: coords.height,
      pixelSize,
      color: maskType === 'text-x' ? textFgColor : blockColor,
      bgColor: textBgColor,
      xText,
    }),
    [currentPage, maskType, pixelSize, blockColor, textBgColor, textFgColor]
  );

  // Convert client pointer event to percentage (0..100) within displayCanvas
  const getPercentCoords = (clientX: number, clientY: number) => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
    return { x, y };
  };

  // Area selection handlers (Pointer Events support both mouse and touch)
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (selectionMode !== 'area') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedMaskId(null);
    const pt = getPercentCoords(e.clientX, e.clientY);
    isDrawingBoxRef.current = true;
    drawOriginRef.current = pt;
    setDraftBox({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingMaskRef.current && selectedMaskId && displayCanvasRef.current) {
      const rect = displayCanvasRef.current.getBoundingClientRect();
      const dxPct = ((e.clientX - dragStartRef.current.mouseX) / rect.width) * 100;
      const dyPct = ((e.clientY - dragStartRef.current.mouseY) / rect.height) * 100;

      setMasks(prev =>
        prev.map(m => {
          if (m.id !== selectedMaskId) return m;
          const nx = Math.max(0, Math.min(100 - m.width, dragStartRef.current.origX + dxPct));
          const ny = Math.max(0, Math.min(100 - m.height, dragStartRef.current.origY + dyPct));
          return { ...m, x: nx, y: ny };
        })
      );
      return;
    }

    if (!isDrawingBoxRef.current || selectionMode !== 'area') return;
    const pt = getPercentCoords(e.clientX, e.clientY);
    const ox = drawOriginRef.current.x;
    const oy = drawOriginRef.current.y;

    setDraftBox({
      x: Math.min(ox, pt.x),
      y: Math.min(oy, pt.y),
      width: Math.abs(pt.x - ox),
      height: Math.abs(pt.y - oy),
    });
  };

  const handleStagePointerUp = () => {
    if (isDraggingMaskRef.current) {
      isDraggingMaskRef.current = false;
      return;
    }

    if (!isDrawingBoxRef.current) return;
    isDrawingBoxRef.current = false;

    if (draftBox && draftBox.width >= 0.6 && draftBox.height >= 0.6) {
      const newMask = buildMaskFromCurrentSettings(draftBox);
      setMasks(prev => [...prev, newMask]);
      setSelectedMaskId(newMask.id);
      setSuccess(false);
    }
    setDraftBox(null);
  };

  const addKeyboardMask = () => {
    setSelectionMode('area');
    const newMask = buildMaskFromCurrentSettings({
      x: 35,
      y: 45,
      width: 30,
      height: 8,
    });
    setMasks(prev => [...prev, newMask]);
    setSelectedMaskId(newMask.id);
    setSuccess(false);
  };

  const handleMaskBoxKeyDown = (e: React.KeyboardEvent, mask: MaskRegion) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      setMasks(prev =>
        prev.map(m => {
          if (m.id !== mask.id) return m;
          if (e.shiftKey) {
            let { width, height } = m;
            if (e.key === 'ArrowLeft') width = Math.max(2, width - 1);
            if (e.key === 'ArrowRight') width = Math.min(100 - m.x, width + 1);
            if (e.key === 'ArrowUp') height = Math.max(2, height - 1);
            if (e.key === 'ArrowDown') height = Math.min(100 - m.y, height + 1);
            return { ...m, width, height };
          }
          let { x, y } = m;
          if (e.key === 'ArrowLeft') x = Math.max(0, x - 1);
          if (e.key === 'ArrowRight') x = Math.min(100 - m.width, x + 1);
          if (e.key === 'ArrowUp') y = Math.max(0, y - 1);
          if (e.key === 'ArrowDown') y = Math.min(100 - m.height, y + 1);
          return { ...m, x, y };
        })
      );
      setSuccess(false);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeMask(mask.id);
    }
  };

  // Text selection handler
  const handleTextLayerMouseUp = () => {
    if (selectionMode !== 'text' || !displayCanvasRef.current || !textLayerRef.current) return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const selectedText = selection.toString();
    if (!selectedText.trim()) {
      selection.removeAllRanges();
      return;
    }

    const range = selection.getRangeAt(0);
    if (!textLayerRef.current.contains(range.commonAncestorContainer)) {
      return;
    }

    const canvasRect = displayCanvasRef.current.getBoundingClientRect();
    const rawRects = Array.from(range.getClientRects()).map(r => ({
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    }));

    const lineRects = mergeLineRects(rawRects);
    if (lineRects.length === 0) {
      selection.removeAllRanges();
      return;
    }

    const xMaskString = textToMaskX(selectedText);
    const createdMasks: MaskRegion[] = [];

    for (let i = 0; i < lineRects.length; i++) {
      const lr = lineRects[i];
      // Add slight vertical/horizontal padding so glyphs are completely covered
      const padX = 2;
      const padY = 1;
      const left = Math.max(canvasRect.left, lr.left - padX);
      const top = Math.max(canvasRect.top, lr.top - padY);
      const right = Math.min(canvasRect.right, lr.right + padX);
      const bottom = Math.min(canvasRect.bottom, lr.bottom + padY);

      const x = ((left - canvasRect.left) / canvasRect.width) * 100;
      const y = ((top - canvasRect.top) / canvasRect.height) * 100;
      const width = ((right - left) / canvasRect.width) * 100;
      const height = ((bottom - top) / canvasRect.height) * 100;

      if (width < 0.3 || height < 0.3) continue;

      // Distribute 'X' string proportionally if selection spans multiple lines
      const lineXText =
        lineRects.length === 1
          ? xMaskString
          : 'X'.repeat(Math.max(2, Math.round((xMaskString.length * lr.width) / lineRects.reduce((s, r) => s + r.width, 0))));

      createdMasks.push(buildMaskFromCurrentSettings({ x, y, width, height }, lineXText));
    }

    if (createdMasks.length > 0) {
      setMasks(prev => [...prev, ...createdMasks]);
      setSelectedMaskId(createdMasks[createdMasks.length - 1].id);
      setSuccess(false);
    }

    selection.removeAllRanges();
  };

  const handleMaskBoxPointerDown = (e: React.PointerEvent<HTMLDivElement>, mask: MaskRegion) => {
    if (selectionMode !== 'area') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedMaskId(mask.id);
    isDraggingMaskRef.current = true;
    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      origX: mask.x,
      origY: mask.y,
    };
  };

  const undoLastMask = () => {
    setMasks(prev => {
      if (prev.length === 0) return prev;
      const next = prev.slice(0, -1);
      setSelectedMaskId(null);
      return next;
    });
  };

  const removeMask = (id: string) => {
    setMasks(prev => prev.filter(m => m.id !== id));
    if (selectedMaskId === id) setSelectedMaskId(null);
  };

  const clearCurrentPageMasks = () => {
    setMasks(prev => prev.filter(m => m.pageNumber !== currentPage));
    setSelectedMaskId(null);
  };

  const updateSelectedMask = (patch: Partial<MaskRegion>) => {
    if (!selectedMaskId) return;
    setMasks(prev => prev.map(m => (m.id === selectedMaskId ? { ...m, ...patch } : m)));
  };

  const handleExport = async () => {
    if (!sourceFile || !sourceBytes || !pdfDocProxy) return;
    if (masks.length === 0) {
      setError('Please add at least one mask before exporting.');
      return;
    }

    setIsExporting(true);
    setError(null);
    setSuccess(false);
    setExportProgress({ current: 1, total: numPages });

    try {
      const renderPageToCanvas = async (pageNumber: number, scale: number) => {
        const page = await pdfDocProxy.getPage(pageNumber);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not create 2D canvas context');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        }).promise;

        return canvas;
      };

      const exportedBytes = await exportMaskedPdf(sourceBytes, masks, renderPageToCanvas, {
        flattenAllPages,
        renderScale: 2.5,
        stripMetadata,
        onProgress: (current, total) => setExportProgress({ current, total }),
      });

      const baseName = sourceFile.name.replace(/\.[^/.]+$/, '');
      downloadFile(exportedBytes, `${baseName}-masked.pdf`);
      setSuccess(true);
    } catch (err: any) {
      console.error(err);
      setError(err?.message || 'Failed to export masked PDF.');
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  const currentPageMasks = masks.filter(m => m.pageNumber === currentPage);
  const selectedMask = masks.find(m => m.id === selectedMaskId) || null;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Scoped PDF.js TextLayer positioning styles */}
      <style>{`
        .pdf-mask-text-layer {
          position: absolute;
          inset: 0;
          overflow: hidden;
          line-height: 1;
          text-align: initial;
          -webkit-text-size-adjust: none;
          text-size-adjust: none;
          transform-origin: 0 0;
          --min-font-size: 1;
          --text-scale-factor: calc(var(--total-scale-factor, 1) * var(--min-font-size));
          --min-font-size-inv: calc(1 / var(--min-font-size));
        }
        .pdf-mask-text-layer :is(span, br) {
          color: transparent;
          position: absolute;
          white-space: pre;
          cursor: text;
          transform-origin: 0% 0%;
          user-select: text;
          -webkit-user-select: text;
        }
        .pdf-mask-text-layer > :not(.markedContent),
        .pdf-mask-text-layer .markedContent span:not(.markedContent) {
          z-index: 1;
          --font-height: 0;
          font-size: calc(var(--text-scale-factor) * var(--font-height));
          --scale-x: 1;
          --rotate: 0deg;
          transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
        }
        .pdf-mask-text-layer .markedContent {
          display: contents;
        }
        .pdf-mask-text-layer ::selection {
          background: rgba(59, 130, 246, 0.35);
          color: transparent;
        }
      `}</style>

      {error && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-sm">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span>
            Masked PDF exported and downloaded! Masked pages were flattened to pixels so underlying data cannot be recovered.
          </span>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <span>Loading PDF document...</span>
        </div>
      )}

      {!sourceFile && !isLoading ? (
        <FileDropzone
          onFilesSelected={handleFileSelected}
          accept=".pdf,application/pdf"
          multiple={false}
          title="Upload PDF to mask sensitive information"
          subtitle="Select text or draw areas to pixelate, cover with a color block, or replace with 'X'—100% locally in your browser."
        />
      ) : sourceFile && (
        <div className="space-y-4">
          {/* Top Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl border border-border/80 bg-card">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2.5 rounded-xl bg-primary/10 text-primary shrink-0">
                <FileText className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-sm text-foreground truncate max-w-sm">
                  {sourceFile.name}
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Page {currentPage} of {numPages} • {masks.length} mask{masks.length === 1 ? '' : 's'} placed
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={undoLastMask}
                disabled={masks.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-medium disabled:opacity-40 transition-colors"
                title="Undo last mask"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>Undo</span>
              </button>

              <button
                onClick={clearCurrentPageMasks}
                disabled={currentPageMasks.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-medium disabled:opacity-40 transition-colors"
                title="Clear masks on this page"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear Page</span>
              </button>

              <button
                onClick={resetTool}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-medium transition-colors"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>New PDF</span>
              </button>

              <button
                onClick={handleExport}
                disabled={isExporting || masks.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold shadow-sm hover:bg-emerald-700 disabled:opacity-40 transition-colors"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>
                      {exportProgress
                        ? `Exporting ${exportProgress.current}/${exportProgress.total}...`
                        : 'Exporting...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>Mask & Download</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Masking Toolbar */}
          <div className="p-4 rounded-2xl border border-border/80 bg-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              {/* Selection Mode */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mr-1">
                  Select:
                </span>
                <div className="inline-flex p-1 rounded-xl bg-muted/60 border border-border/60">
                  <button
                    onClick={() => setSelectionMode('area')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      selectionMode === 'area'
                        ? 'bg-background text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <SquareDashed className="h-3.5 w-3.5" />
                    <span>Area</span>
                  </button>
                  <button
                    onClick={() => setSelectionMode('text')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      selectionMode === 'text'
                        ? 'bg-background text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Type className="h-3.5 w-3.5" />
                    <span>Text</span>
                  </button>
                </div>
              </div>

              {/* Mask Style */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mr-1">
                  Mask Style:
                </span>
                <div className="inline-flex p-1 rounded-xl bg-muted/60 border border-border/60">
                  <button
                    onClick={() => {
                      setMaskType('pixelate');
                      if (selectedMask) updateSelectedMask({ type: 'pixelate' });
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      (selectedMask?.type ?? maskType) === 'pixelate'
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Grid3x3 className="h-3.5 w-3.5" />
                    <span>Pixelate</span>
                  </button>
                  <button
                    onClick={() => {
                      setMaskType('color');
                      if (selectedMask) updateSelectedMask({ type: 'color', color: blockColor });
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      (selectedMask?.type ?? maskType) === 'color'
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span>Color Block</span>
                  </button>
                  <button
                    onClick={() => {
                      setMaskType('text-x');
                      if (selectedMask) {
                        updateSelectedMask({
                          type: 'text-x',
                          bgColor: textBgColor,
                          color: textFgColor,
                        });
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      (selectedMask?.type ?? maskType) === 'text-x'
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>Replace with &apos;X&apos;</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Contextual Style Options */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-border/60 text-xs">
              {(selectedMask?.type ?? maskType) === 'pixelate' && (
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground font-medium">Pixel Size:</span>
                  <input
                    type="range"
                    min={6}
                    max={28}
                    step={2}
                    value={selectedMask?.type === 'pixelate' ? selectedMask.pixelSize : pixelSize}
                    onChange={e => {
                      const val = Number(e.target.value);
                      setPixelSize(val);
                      if (selectedMask?.type === 'pixelate') {
                        updateSelectedMask({ pixelSize: val });
                      }
                    }}
                    className="w-32 accent-primary"
                  />
                  <span className="font-mono text-foreground w-10">
                    {selectedMask?.type === 'pixelate' ? selectedMask.pixelSize : pixelSize}px
                  </span>
                </div>
              )}

              {(selectedMask?.type ?? maskType) === 'color' && (
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="text-muted-foreground font-medium">Block Color:</span>
                  {COLOR_PRESETS.map(preset => {
                    const activeColor = selectedMask?.type === 'color' ? selectedMask.color : blockColor;
                    return (
                      <button
                        key={preset.value}
                        onClick={() => {
                          setBlockColor(preset.value);
                          if (selectedMask?.type === 'color') {
                            updateSelectedMask({ color: preset.value });
                          }
                        }}
                        className={`h-6 w-6 rounded-full border-2 transition-transform ${
                          activeColor.toLowerCase() === preset.value
                            ? 'border-primary scale-110'
                            : 'border-border'
                        }`}
                        style={{ backgroundColor: preset.value }}
                        title={preset.label}
                      />
                    );
                  })}
                  <label className="inline-flex items-center gap-1.5 ml-1 cursor-pointer text-muted-foreground hover:text-foreground">
                    <span>Custom:</span>
                    <input
                      type="color"
                      value={selectedMask?.type === 'color' ? selectedMask.color : blockColor}
                      onChange={e => {
                        setBlockColor(e.target.value);
                        if (selectedMask?.type === 'color') {
                          updateSelectedMask({ color: e.target.value });
                        }
                      }}
                      className="h-6 w-7 rounded border border-border bg-transparent cursor-pointer"
                    />
                  </label>
                </div>
              )}

              {(selectedMask?.type ?? maskType) === 'text-x' && (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-muted-foreground font-medium">Background &amp; Text:</span>
                  {TEXT_BG_PRESETS.map(preset => {
                    const activeBg = selectedMask?.type === 'text-x' ? selectedMask.bgColor : textBgColor;
                    return (
                      <button
                        key={preset.label}
                        onClick={() => {
                          setTextBgColor(preset.bg);
                          setTextFgColor(preset.fg);
                          if (selectedMask?.type === 'text-x') {
                            updateSelectedMask({ bgColor: preset.bg, color: preset.fg });
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono font-bold transition-all ${
                          activeBg.toLowerCase() === preset.bg
                            ? 'border-primary ring-1 ring-primary/40'
                            : 'border-border'
                        }`}
                        style={{ backgroundColor: preset.bg, color: preset.fg }}
                      >
                        XXX
                      </button>
                    );
                  })}
                  {selectedMask?.type === 'text-x' && (
                    <label className="inline-flex items-center gap-1.5">
                      <span className="text-muted-foreground">Text:</span>
                      <input
                        type="text"
                        value={selectedMask.xText}
                        onChange={e => updateSelectedMask({ xText: e.target.value })}
                        placeholder="Auto XXXX"
                        className="px-2 py-1 rounded-lg border border-border bg-background text-xs font-mono w-28"
                      />
                    </label>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4 ml-auto">
                <div className="inline-flex items-center gap-1.5">
                  <label className="inline-flex items-center gap-2 cursor-pointer text-muted-foreground hover:text-foreground">
                    <input
                      type="checkbox"
                      checked={flattenAllPages}
                      onChange={e => setFlattenAllPages(e.target.checked)}
                      className="rounded border-border accent-primary"
                    />
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                    <span>Flatten all pages (max privacy)</span>
                  </label>
                  <div className="relative group">
                    <button
                      type="button"
                      aria-label="About Flatten all pages"
                      className="p-0.5 rounded-full text-muted-foreground hover:text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                    <div
                      role="tooltip"
                      className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity absolute right-0 bottom-full mb-2 w-64 p-2.5 rounded-xl border border-border bg-popover text-popover-foreground text-[11px] leading-snug shadow-lg z-40"
                    >
                      Masked pages are always flattened to pixels so hidden data cannot be copied. Enable{' '}
                      <span className="font-semibold">Flatten all pages</span> to also rasterize unmasked pages.
                    </div>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer text-muted-foreground hover:text-foreground">
                  <input
                    type="checkbox"
                    checked={stripMetadata}
                    onChange={e => setStripMetadata(e.target.checked)}
                    className="rounded border-border accent-primary"
                  />
                  <span>Strip PDF metadata</span>
                </label>
              </div>
            </div>
          </div>

          {/* Page Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-border/80 bg-card text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCurrentPage(p => Math.max(1, p - 1));
                  setSelectedMaskId(null);
                }}
                disabled={currentPage <= 1}
                aria-label="Previous page"
                className="p-1.5 rounded-lg border border-border hover:bg-muted disabled:opacity-30"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="font-semibold text-foreground">
                Page {currentPage} of {numPages}
              </span>
              <button
                type="button"
                onClick={() => {
                  setCurrentPage(p => Math.min(numPages, p + 1));
                  setSelectedMaskId(null);
                }}
                disabled={currentPage >= numPages}
                aria-label="Next page"
                className="p-1.5 rounded-lg border border-border hover:bg-muted disabled:opacity-30"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-3 text-muted-foreground">
              {selectionMode === 'text' ? (
                hasPageText ? (
                  <span>Highlight any text on the page to mask it automatically.</span>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    No selectable text found on this page — switch to Area select.
                  </span>
                )
              ) : (
                <>
                  <span>Drag to draw, or use Add Mask + arrow keys.</span>
                  <button
                    type="button"
                    onClick={addKeyboardMask}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-background hover:bg-muted text-foreground font-semibold transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Mask</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* PDF Interactive Canvas Stage */}
          <div
            ref={stageContainerRef}
            className="rounded-2xl border border-border/80 bg-muted/30 p-4 flex justify-center overflow-x-auto"
          >
            <div
              className={`relative inline-block shadow-lg border border-border bg-white select-none ${
                selectionMode === 'area' ? 'cursor-crosshair touch-none' : ''
              }`}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
            >
              <canvas ref={displayCanvasRef} className="block" />

              {/* PDF.js TextLayer for native text selection */}
              <div
                ref={textLayerRef}
                onPointerUp={handleTextLayerMouseUp}
                className={`pdf-mask-text-layer ${
                  selectionMode === 'text' ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
              />

              {/* Interactive bounding boxes for placed masks (clickable in Area mode) */}
              {selectionMode === 'area' &&
                currentPageMasks.map(mask => {
                  const isSelected = mask.id === selectedMaskId;
                  return (
                    <div
                      key={mask.id}
                      tabIndex={0}
                      role="button"
                      aria-label={`Mask on page ${mask.pageNumber}. Use arrow keys to move, Shift+arrow to resize, Delete to remove.`}
                      onFocus={() => setSelectedMaskId(mask.id)}
                      onKeyDown={e => handleMaskBoxKeyDown(e, mask)}
                      onPointerDown={e => handleMaskBoxPointerDown(e, mask)}
                      style={{
                        left: `${mask.x}%`,
                        top: `${mask.y}%`,
                        width: `${mask.width}%`,
                        height: `${mask.height}%`,
                      }}
                      className={`absolute group cursor-move touch-none transition-shadow ${
                        isSelected
                          ? 'ring-2 ring-primary ring-offset-1 z-20'
                          : 'hover:ring-1 hover:ring-primary/70 z-10'
                      }`}
                    >
                      {isSelected && (
                        <button
                          onPointerDown={e => e.stopPropagation()}
                          onClick={e => {
                            e.stopPropagation();
                            removeMask(mask.id);
                          }}
                          className="absolute -top-2.5 -right-2.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center shadow-md hover:scale-110 transition-transform"
                          title="Remove mask"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })}

              {/* Live area-draw selection box */}
              {draftBox && (
                <div
                  style={{
                    left: `${draftBox.x}%`,
                    top: `${draftBox.y}%`,
                    width: `${draftBox.width}%`,
                    height: `${draftBox.height}%`,
                  }}
                  className="absolute border-2 border-dashed border-primary bg-primary/15 pointer-events-none z-30"
                />
              )}
            </div>
          </div>

          {/* Placed Masks Summary */}
          {masks.length > 0 && (
            <div className="p-4 rounded-2xl border border-border/80 bg-card space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Applied Masks ({masks.length})
                </h4>
                <span className="text-[11px] text-muted-foreground">
                  Click any item to jump to its page
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {masks.map((mask, idx) => {
                  const isSelected = mask.id === selectedMaskId;
                  const typeLabel =
                    mask.type === 'pixelate'
                      ? `Pixelate (${mask.pixelSize}px)`
                      : mask.type === 'color'
                      ? `Color (${mask.color})`
                      : `Text (${mask.xText || 'XXXX'})`;

                  return (
                    <div
                      key={mask.id}
                      className={`inline-flex items-center gap-1 rounded-xl border text-xs transition-colors ${
                        isSelected
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-background hover:bg-muted text-muted-foreground'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentPage(mask.pageNumber);
                          setSelectedMaskId(mask.id);
                          setSelectionMode('area');
                        }}
                        className="inline-flex items-center gap-2 pl-2.5 py-1.5 text-left"
                      >
                        <span className="font-semibold text-foreground">
                          #{idx + 1} P{mask.pageNumber}
                        </span>
                        <span className="truncate max-w-[160px]">{typeLabel}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeMask(mask.id)}
                        className="p-1 mr-1 rounded hover:bg-destructive/15 hover:text-destructive"
                        title="Delete mask"
                        aria-label={`Delete mask ${idx + 1}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
