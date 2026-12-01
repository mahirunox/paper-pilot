import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { Scissors, X } from 'lucide-react';
import { extractMathLayoutHint, extractRangeSpanGeoms } from '../mathExtract.js';
import type { AnnotationItem, HighlightRect, SelectionDraft } from '../types.js';

// Run PDF.js in-process via fake-worker hook so strict MCP App CSP (`default-src 'none'`)
// never attempts to spawn an external or blob Web Worker.
(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

export interface PdfViewportProps {
  pdfBytes: Uint8Array | null;
  loadingProgress: number | null;
  scale: number;
  initialPage?: number;
  jumpTarget: { page: number; seq: number } | null;
  annotations: AnnotationItem[];
  snipMode: boolean;
  onExitSnipMode: () => void;
  onNumPages: (total: number) => void;
  onCurrentPageChange: (page: number) => void;
  onTextSelected: (draft: SelectionDraft) => void;
  onClearSelection: () => void;
  onHighlightClick: (ann: AnnotationItem) => void;
  onSnipCaptured: (page: number, dataUrl: string) => void;
}

interface PageCardProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  defaultDims: { width: number; height: number };
  annotations: AnnotationItem[];
  snipMode: boolean;
  scrollRoot: HTMLDivElement | null;
  forceRender: boolean;
  registerPageEl: (page: number, el: HTMLDivElement | null) => void;
  onTextSelected: (draft: SelectionDraft) => void;
  onHighlightClick: (ann: AnnotationItem) => void;
  onSnipCaptured: (page: number, dataUrl: string) => void;
}

interface DragRect {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function normalizeSelectedText(raw: string): string {
  return raw
    .replace(/-\s*\r?\n\s*/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractContextSnippet(pageText: string, selected: string): string {
  if (!pageText) return selected;
  const hay = pageText.replace(/\s+/g, ' ');
  const probe = selected.slice(0, Math.min(48, selected.length));
  const idx = hay.toLowerCase().indexOf(probe.toLowerCase());
  if (idx < 0) return selected;
  const start = Math.max(0, idx - 180);
  const end = Math.min(hay.length, idx + selected.length + 220);
  return hay.slice(start, end).trim();
}

function mergeLineRects(rects: HighlightRect[]): HighlightRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: HighlightRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - r.y) < 0.01 &&
      Math.abs(prev.h - r.h) < 0.015 &&
      r.x <= prev.x + prev.w + 0.015
    ) {
      const right = Math.max(prev.x + prev.w, r.x + r.w);
      prev.w = right - prev.x;
      prev.h = Math.max(prev.h, r.h);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

const PdfPageCard: React.FC<PageCardProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    scale,
    defaultDims,
    annotations,
    snipMode,
    scrollRoot,
    forceRender,
    registerPageEl,
    onTextSelected,
    onHighlightClick,
    onSnipCaptured,
  }) => {
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const textLayerRef = useRef<HTMLDivElement | null>(null);
    const pageTextRef = useRef<string>('');
    const [inRange, setInRange] = useState(forceRender);
    const [dims, setDims] = useState<{ width: number; height: number }>(defaultDims);
    const [snipDrag, setSnipDrag] = useState<DragRect | null>(null);

    useEffect(() => {
      if (forceRender) setInRange(true);
    }, [forceRender]);

    useEffect(() => {
      if (!inRange) {
        setDims(defaultDims);
      }
    }, [defaultDims, inRange]);

    const setRef = useCallback(
      (el: HTMLDivElement | null) => {
        wrapRef.current = el;
        registerPageEl(pageNumber, el);
      },
      [pageNumber, registerPageEl],
    );

    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const obs = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            setInRange(entry.isIntersecting);
          }
        },
        { root: scrollRoot, rootMargin: '850px 0px' },
      );
      obs.observe(el);
      return () => obs.disconnect();
    }, [scrollRoot]);

    useEffect(() => {
      if (!inRange) {
        // Reclaim off-screen HiDPI canvas & TextLayer DOM so long PDFs / multi-paper sessions keep flat memory
        const canvas = canvasRef.current;
        if (canvas && (canvas.width > 0 || canvas.height > 0)) {
          canvas.width = 0;
          canvas.height = 0;
        }
        const textContainer = textLayerRef.current;
        if (textContainer && textContainer.childNodes.length > 0) {
          textContainer.innerHTML = '';
        }
        return;
      }
      let cancelled = false;
      let renderTask: pdfjsLib.RenderTask | null = null;
      let textLayer: pdfjsLib.TextLayer | null = null;

      (async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;
          const viewport = page.getViewport({ scale });
          const cssW = Math.floor(viewport.width);
          const cssH = Math.floor(viewport.height);
          setDims({ width: cssW, height: cssH });

          const canvas = canvasRef.current;
          if (!canvas || cancelled) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${cssW}px`;
          canvas.style.height = `${cssH}px`;

          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          renderTask = page.render({ canvasContext: ctx, viewport });
          await renderTask.promise;
          if (cancelled) return;

          const textContainer = textLayerRef.current;
          if (!textContainer || cancelled) return;
          textContainer.innerHTML = '';
          textContainer.style.setProperty('--scale-factor', String(scale));

          const textContent = await page.getTextContent();
          if (cancelled) return;
          pageTextRef.current = textContent.items
            .map((it) => ('str' in it ? it.str : ''))
            .join(' ');

          textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          await textLayer.render();
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          if (name !== 'RenderingCancelledException' && name !== 'AbortException') {
            console.warn(`[paper-pilot] render page ${pageNumber} warning:`, err);
          }
        }
      })();

      return () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          // ignore
        }
        try {
          textLayer?.cancel();
        } catch {
          // ignore
        }
      };
    }, [pdfDoc, pageNumber, scale, inRange]);

    const handleTextMouseUp = () => {
      if (snipMode) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const layerEl = textLayerRef.current;
      const wrapEl = wrapRef.current;
      if (!layerEl || !wrapEl) return;

      const range = sel.getRangeAt(0);
      if (
        !layerEl.contains(range.startContainer) &&
        !layerEl.contains(range.endContainer)
      ) {
        return;
      }

      const cleaned = normalizeSelectedText(sel.toString());
      if (cleaned.length < 2) return;

      const wrapRect = wrapEl.getBoundingClientRect();
      if (wrapRect.width <= 0 || wrapRect.height <= 0) return;

      const clientRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 1 && r.height > 1,
      );
      const normRects: HighlightRect[] = clientRects.map((r) => ({
        x: Math.max(0, (r.left - wrapRect.left) / wrapRect.width),
        y: Math.max(0, (r.top - wrapRect.top) / wrapRect.height),
        w: Math.min(1, r.width / wrapRect.width),
        h: Math.min(1, r.height / wrapRect.height),
      }));
      const merged = mergeLineRects(normRects);
      const bound = range.getBoundingClientRect();
      let mathHint: string | undefined;
      try {
        const geoms = extractRangeSpanGeoms(layerEl, range);
        mathHint = extractMathLayoutHint(geoms);
      } catch {
        mathHint = undefined;
      }

      onTextSelected({
        page: pageNumber,
        text: cleaned,
        contextSnippet: extractContextSnippet(pageTextRef.current, cleaned),
        mathHint,
        rects: merged,
        anchorX: bound.left + bound.width / 2,
        anchorY: bound.bottom,
      });
    };

    const handleSnipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!snipMode) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      e.currentTarget.setPointerCapture(e.pointerId);
      setSnipDrag({ startX: x, startY: y, curX: x, curY: y });
    };

    const handleSnipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!snipDrag) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      setSnipDrag((prev) => (prev ? { ...prev, curX: x, curY: y } : null));
    };

    const handleSnipPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!snipDrag) return;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const x1 = Math.min(snipDrag.startX, snipDrag.curX);
      const y1 = Math.min(snipDrag.startY, snipDrag.curY);
      const w = Math.abs(snipDrag.curX - snipDrag.startX);
      const h = Math.abs(snipDrag.curY - snipDrag.startY);
      setSnipDrag(null);

      if (w < 12 || h < 12) return;
      const canvas = canvasRef.current;
      const wrapEl = wrapRef.current;
      if (!canvas || !wrapEl) return;

      const scaleX = canvas.width / wrapEl.clientWidth;
      const scaleY = canvas.height / wrapEl.clientHeight;
      const sx = Math.max(0, Math.floor(x1 * scaleX));
      const sy = Math.max(0, Math.floor(y1 * scaleY));
      const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(w * scaleX)));
      const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(h * scaleY)));

      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      const outCtx = out.getContext('2d');
      if (!outCtx) return;
      outCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      onSnipCaptured(pageNumber, out.toDataURL('image/png'));
    };

    const dragBoxStyle = snipDrag
      ? {
          left: Math.min(snipDrag.startX, snipDrag.curX),
          top: Math.min(snipDrag.startY, snipDrag.curY),
          width: Math.abs(snipDrag.curX - snipDrag.startX),
          height: Math.abs(snipDrag.curY - snipDrag.startY),
        }
      : null;

    return (
      <div
        ref={setRef}
        data-page-number={pageNumber}
        className="pl-pdf-page-wrap"
        style={{ width: dims.width, height: dims.height }}
      >
        <div className="pl-pdf-page-num">p.{pageNumber}</div>
        <canvas ref={canvasRef} className="pl-pdf-canvas" />

        <div className="pl-highlight-layer">
          {annotations.map((ann) =>
            ann.rects.map((r, idx) => (
              <div
                key={`${ann.id}-${idx}`}
                className={`pl-hl-rect pl-hl-${ann.color}`}
                title={ann.note || ann.translation || ann.selectedText.slice(0, 80)}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onHighlightClick(ann);
                }}
              />
            )),
          )}
        </div>

        <div
          ref={textLayerRef}
          className="pl-text-layer"
          onMouseUp={handleTextMouseUp}
        />

        {snipMode && (
          <div
            className="pl-snip-layer"
            onPointerDown={handleSnipPointerDown}
            onPointerMove={handleSnipPointerMove}
            onPointerUp={handleSnipPointerUp}
          >
            {dragBoxStyle && <div className="pl-snip-box" style={dragBoxStyle} />}
          </div>
        )}
      </div>
    );
  },
);

export const PdfViewport: React.FC<PdfViewportProps> = ({
  pdfBytes,
  loadingProgress,
  scale,
  initialPage = 1,
  jumpTarget,
  annotations,
  snipMode,
  onExitSnipMode,
  onNumPages,
  onCurrentPageChange,
  onTextSelected,
  onClearSelection,
  onHighlightClick,
  onSnipCaptured,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [docError, setDocError] = useState('');
  const [baseSize, setBaseSize] = useState<{ w: number; h: number }>({ w: 595, h: 842 });

  const registerPageEl = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElsRef.current.set(page, el);
    } else {
      pageElsRef.current.delete(page);
    }
  }, []);

  useEffect(() => {
    if (!pdfBytes || pdfBytes.byteLength === 0) {
      setPdfDoc(null);
      setNumPages(0);
      setDocError('');
      return;
    }

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    setDocError('');

    (async () => {
      try {
        activeTask = pdfjsLib.getDocument({
          data: pdfBytes.slice(),
          isEvalSupported: false,
          useSystemFonts: true,
        });
        const doc = await activeTask.promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        loadedDoc = doc;
        try {
          const p1 = await doc.getPage(1);
          const vp1 = p1.getViewport({ scale: 1 });
          if (!cancelled) {
            setBaseSize({ w: vp1.width, h: vp1.height });
          }
        } catch {
          // Keep default A4 aspect ratio
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        onNumPages(doc.numPages);
      } catch (err) {
        if (!cancelled) {
          setDocError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        activeTask?.destroy();
      } catch {
        // ignore
      }
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
  }, [pdfBytes, onNumPages]);

  // Observe visible page for toolbar page indicator
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || numPages === 0) return;

    const ratios = new Map<number, number>();
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.pageNumber || '0');
          if (p > 0) {
            ratios.set(p, entry.isIntersecting ? entry.intersectionRatio : 0);
          }
        }
        let bestPage = 0;
        let bestRatio = 0;
        for (const [p, r] of ratios.entries()) {
          if (r > bestRatio) {
            bestRatio = r;
            bestPage = p;
          }
        }
        if (bestPage > 0) {
          onCurrentPageChange(bestPage);
        }
      },
      { root, threshold: [0.1, 0.35, 0.6, 0.85] },
    );

    for (const el of pageElsRef.current.values()) {
      obs.observe(el);
    }
    return () => obs.disconnect();
  }, [numPages, pdfDoc, onCurrentPageChange]);

  // Scroll to requested page
  useEffect(() => {
    if (!jumpTarget || !pdfDoc) return;
    const targetEl = pageElsRef.current.get(jumpTarget.page);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [jumpTarget, pdfDoc]);

  // Escape exits snip mode
  useEffect(() => {
    if (!snipMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onExitSnipMode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snipMode, onExitSnipMode]);

  const annotationsByPage = React.useMemo(() => {
    const map = new Map<number, AnnotationItem[]>();
    for (const ann of annotations) {
      const arr = map.get(ann.page) || [];
      arr.push(ann);
      map.set(ann.page, arr);
    }
    return map;
  }, [annotations]);

  const defaultDims = React.useMemo(
    () => ({
      width: Math.floor(baseSize.w * scale),
      height: Math.floor(baseSize.h * scale),
    }),
    [baseSize, scale],
  );

  if (docError) {
    return (
      <div className="pl-pdf-scroll">
        <div className="pl-error-banner" style={{ maxWidth: 460 }}>
          PDF 渲染失败：{docError}
        </div>
      </div>
    );
  }

  if (!pdfDoc) {
    return (
      <div className="pl-pdf-scroll" style={{ justifyContent: 'center' }}>
        <div className="pl-empty">
          <div>正在加载 PDF 文档{loadingProgress !== null ? ` (${loadingProgress}%)` : '...'}</div>
          {loadingProgress !== null && (
            <div className="pl-loading-bar">
              <div className="pl-loading-fill" style={{ width: `${loadingProgress}%` }} />
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="pl-pdf-scroll"
      onMouseDown={() => onClearSelection()}
    >
      {snipMode && (
        <div className="pl-snip-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Scissors size={13} style={{ color: 'var(--accent)' }} />
            在页面上拖拽框选公式或图表，松手后自动发给左侧 Agent 解读
          </span>
          <button className="pl-btn pl-btn-outline" style={{ height: 24 }} onClick={onExitSnipMode}>
            <X size={12} /> 退出框选
          </button>
        </div>
      )}

      {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNumber) => (
        <PdfPageCard
          key={pageNumber}
          pdfDoc={pdfDoc}
          pageNumber={pageNumber}
          scale={scale}
          defaultDims={defaultDims}
          annotations={annotationsByPage.get(pageNumber) || []}
          snipMode={snipMode}
          scrollRoot={scrollRef.current}
          forceRender={
            pageNumber === initialPage ||
            Boolean(jumpTarget && Math.abs(jumpTarget.page - pageNumber) <= 1)
          }
          registerPageEl={registerPageEl}
          onTextSelected={onTextSelected}
          onHighlightClick={onHighlightClick}
          onSnipCaptured={onSnipCaptured}
        />
      ))}
    </div>
  );
};
