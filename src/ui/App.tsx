import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod/v4';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Library,
  MessageSquarePlus,
  Minus,
  NotebookPen,
  Plus,
  Scissors,
  Send,
  Settings,
  X,
  Zap,
} from 'lucide-react';
import { AskPaperPopover } from './components/AskPaperPopover.js';
import { LibraryPanel, type InitialZoteroPayload } from './components/LibraryPanel.js';
import { NotesDrawer } from './components/NotesDrawer.js';
import { PdfViewport } from './components/PdfViewport.js';
import {
  PresentationModal,
  type PresentationRequestOptions,
} from './components/PresentationModal.js';
import { SelectionPopover } from './components/SelectionPopover.js';
import { SettingsModal } from './components/SettingsModal.js';
import { baseName, toFileUri } from './pathUtils.js';
import type {
  AnnotationItem,
  HighlightColor,
  PaperMeta,
  PaperRecord,
  PresentationSettings,
  PresentationTemplatePreset,
  PublicSettings,
  QaItem,
  QaScope,
  SelectionDraft,
  TranslatorProvider,
  TranslatorStatus,
  ZoteroPaperSummary,
} from './types.js';

const DEFAULT_PRESENTATION_SETTINGS: PresentationSettings = {
  skillMode: 'auto',
  customSkillName: '',
  defaultMode: 'default',
  defaultScenario: 'group_meeting',
  defaultSlideRange: '10-14',
  defaultLanguage: '中文（保留关键英文术语）',
  defaultPptxStrategy: 'fill_native',
  templates: [],
  defaultTemplateId: '',
  templateWorkspace: '',
};

const CHUNK_BYTES = 512 * 1024;
const FOCUS_REFRESH_INTERVAL = 2_000;
const QA_POLL_INTERVAL = 2_500;
const QA_POLL_LIMIT = 90_000;

const SNIP_QUICK_QUESTIONS = [
  '精准翻译此段（完整保留数学公式与符号，输出中文 + LaTeX）',
  '推导并解释这个公式的含义与每项符号',
  '解读这张图表传达的核心实验结论',
  '把图中公式转为 LaTeX 并说明直观意义',
];

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function fingerprintBytes(bytes: Uint8Array): string {
  const head = Array.from(bytes.slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const tail = Array.from(bytes.slice(Math.max(0, bytes.length - 16)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${bytes.byteLength}:${head}:${tail}`;
}

function applyThemeContext(ctx?: McpUiHostContext | null): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export const AppRoot: React.FC = () => {
  const appRef = useRef<McpApp | null>(null);
  const loadSeqRef = useRef(0);
  const hydratedRef = useRef(false);
  const pageSaveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const qaPolling = useRef<{
    docId: string;
    watch: (qaId: string) => void;
    prune: (items: QaItem[]) => void;
  } | null>(null);

  const [connected, setConnected] = useState(false);
  const [hostLabel, setHostLabel] = useState('Agent');
  const [canMessage, setCanMessage] = useState(false);
  const [canAttachContext, setCanAttachContext] = useState(false);

  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [translatorStatus, setTranslatorStatus] = useState<TranslatorStatus | null>(null);
  const [detectedVaults, setDetectedVaults] = useState<string[]>([]);
  const [recent, setRecent] = useState<PaperMeta[]>([]);
  const [initialZotero, setInitialZotero] = useState<InitialZoteroPayload | null>(null);

  const [record, setRecord] = useState<PaperRecord | null>(null);
  const docId = record?.meta.docId;
  const currentRecord = useRef(record);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<number | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [jumpTarget, setJumpTarget] = useState<{ page: number; seq: number } | null>(null);
  const [scale, setScale] = useState(() => (window.innerWidth < 560 ? 0.95 : 1.15));

  const [showLibrary, setShowLibrary] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showAskPopover, setShowAskPopover] = useState(false);
  const [showPresentationModal, setShowPresentationModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [obsidianNoteExists, setObsidianNoteExists] = useState(false);
  const [snipMode, setSnipMode] = useState(false);
  const [selection, setSelection] = useState<SelectionDraft | null>(null);
  const [pendingSnip, setPendingSnip] = useState<{
    page: number;
    dataUrl: string;
    question: string;
    sending: boolean;
  } | null>(null);
  const [toast, setToast] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2800);
  }, []);

  const callServer = useCallback(
    async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<T> => {
      const app = appRef.current;
      if (!app) {
        throw new Error('MCP App 尚未连接宿主');
      }
      const res = await app.callServerTool({ name, arguments: args });
      if (res.isError) {
        const text = res.content?.find((c) => c.type === 'text');
        throw new Error((text && 'text' in text ? text.text : '') || `工具 ${name} 调用失败`);
      }
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        return res.structuredContent as T;
      }
      return {} as T;
    },
    [],
  );

  const handleRefreshRecord = useCallback(async (silent = false) => {
    const snapshot = currentRecord.current;
    const activePaper = qaPolling.current;
    if (!docId || !activePaper || snapshot?.meta.docId !== docId) return;
    const request = refreshInFlight.current ?? callServer<{
      record: PaperRecord;
      obsidianNoteExists?: boolean;
    }>(
      'app_refresh_paper', { docId },
    ).then(({ record: latest, obsidianNoteExists: noteExists }) => {
      if (qaPolling.current === activePaper && latest) {
        // A local edit or a paper change may have landed while the refresh was in flight.
        setRecord((prev) => prev === snapshot ? latest : prev);
        setObsidianNoteExists(Boolean(noteExists));
      }
    });
    refreshInFlight.current = request;
    try {
      await request;
      if (!silent && qaPolling.current === activePaper) showToast('已同步最新笔记与问答');
    } catch (err) {
      if (!silent && qaPolling.current === activePaper) {
        showToast(`刷新失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (refreshInFlight.current === request) refreshInFlight.current = null;
    }
  }, [callServer, docId, showToast]);

  useLayoutEffect(() => {
    currentRecord.current = record;
    if (record && qaPolling.current?.docId === record.meta.docId) {
      qaPolling.current.prune(record.qa);
    }
  }, [record]);

  useLayoutEffect(() => {
    if (!docId) return;
    const deadlines = new Map<string, number>();
    let timer: number | undefined;
    let polling = false;
    let active = true;

    const prune = (items: QaItem[]) => {
      const now = Date.now();
      for (const [qaId, deadline] of deadlines) {
        if (deadline <= now || items.some((item) => item.id === qaId && item.answer?.trim())) {
          deadlines.delete(qaId);
        }
      }
      if (deadlines.size === 0 && timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const schedule = () => {
      if (!active || polling || timer !== undefined || deadlines.size === 0) return;
      timer = window.setTimeout(async () => {
        timer = undefined;
        prune(currentRecord.current?.qa ?? []);
        if (deadlines.size === 0) return;
        polling = true;
        await handleRefreshRecord(true);
        polling = false;
        schedule();
      }, QA_POLL_INTERVAL);
    };
    qaPolling.current = {
      docId,
      watch: (qaId) => {
        deadlines.set(qaId, Date.now() + QA_POLL_LIMIT);
        prune(currentRecord.current?.qa ?? []);
        schedule();
      },
      prune,
    };
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      qaPolling.current = null;
      refreshInFlight.current = null;
    };
  }, [docId, handleRefreshRecord]);

  const watchQaAnswer = useCallback((sentDocId: string, qaId: string) => {
    if (qaId && qaPolling.current?.docId === sentDocId) qaPolling.current.watch(qaId);
  }, []);

  useEffect(() => {
    if (connected && showNotes) void handleRefreshRecord(true);
  }, [connected, showNotes, handleRefreshRecord]);

  useEffect(() => {
    if (!connected || !docId) return;
    let lastFocusRefresh = 0;
    const refreshOnFocus = () => {
      const now = Date.now();
      if (document.visibilityState !== 'visible' || now - lastFocusRefresh < FOCUS_REFRESH_INTERVAL) return;
      lastFocusRefresh = now;
      void handleRefreshRecord(true);
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnFocus);
    return () => {
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  }, [connected, docId, handleRefreshRecord]);

  const loadPdfByDocId = useCallback(
    async (docId: string) => {
      const seq = ++loadSeqRef.current;
      setPdfBytes(null);
      setLoadingProgress(0);
      setNumPages(0);
      setSelection(null);

      try {
        const first = await callServer<{
          offset: number;
          bytesRead: number;
          totalBytes: number;
          done: boolean;
          base64: string;
        }>('app_read_pdf_chunk', { docId, offset: 0, length: CHUNK_BYTES });
        if (seq !== loadSeqRef.current) return;

        const total = first.totalBytes;
        const buffer = new Uint8Array(total);
        let written = 0;

        const writeChunk = (b64: string, at: number) => {
          const decoded = decodeBase64ToBytes(b64);
          buffer.set(decoded, at);
          return decoded.byteLength;
        };

        if (first.base64) {
          written += writeChunk(first.base64, first.offset);
        }
        setLoadingProgress(total > 0 ? Math.min(99, Math.round((written / total) * 100)) : 100);

        let offset = first.offset + first.bytesRead;
        let done = first.done || first.bytesRead === 0;
        // Fetch 2 chunks concurrently (stays safely within Antigravity's 4 in-flight call cap)
        while (!done && offset < total) {
          const offsets: number[] = [];
          while (offsets.length < 2 && offset < total) {
            offsets.push(offset);
            offset += CHUNK_BYTES;
          }
          const batch = await Promise.all(
            offsets.map((off) =>
              callServer<{
                offset: number;
                bytesRead: number;
                totalBytes: number;
                done: boolean;
                base64: string;
              }>('app_read_pdf_chunk', { docId, offset: off, length: CHUNK_BYTES }),
            ),
          );
          if (seq !== loadSeqRef.current) return;
          for (const next of batch) {
            if (next.base64) {
              written += writeChunk(next.base64, next.offset);
            }
            if (next.done || next.bytesRead === 0) {
              done = true;
            }
          }
          setLoadingProgress(total > 0 ? Math.min(99, Math.round((written / total) * 100)) : 100);
        }

        if (seq !== loadSeqRef.current) return;
        setPdfBytes(buffer);
        setLoadingProgress(null);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setLoadingProgress(null);
        showToast(`PDF 加载失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [callServer, showToast],
  );

  const loadAntigravityFileView = useCallback(
    async (file: { name: string; resourceUri: string }) => {
      const app = appRef.current;
      if (!app) return;
      const seq = ++loadSeqRef.current;
      setPdfBytes(null);
      setLoadingProgress(15);
      setSelection(null);

      try {
        const res = await app.readServerResource({ uri: file.resourceUri });
        if (seq !== loadSeqRef.current) return;
        const first = res.contents?.[0];
        if (!first || !('blob' in first) || typeof first.blob !== 'string') {
          throw new Error('宿主未返回二进制 PDF 数据');
        }
        const bytes = decodeBase64ToBytes(first.blob);
        setLoadingProgress(80);
        const reg = await callServer<{ record: PaperRecord }>('app_register_file_view', {
          fileName: file.name,
          contentKey: fingerprintBytes(bytes),
          sizeBytes: bytes.byteLength,
        });
        if (seq !== loadSeqRef.current) return;
        setRecord(reg.record);
        setObsidianNoteExists(false);
        setShowAskPopover(false);
        setShowPresentationModal(false);
        setCurrentPage(reg.record.lastPage || 1);
        setPageInput(String(reg.record.lastPage || 1));
        setPdfBytes(bytes);
        setLoadingProgress(null);
        if (reg.record.lastPage > 1) {
          setJumpTarget({ page: reg.record.lastPage, seq: Date.now() });
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setLoadingProgress(null);
        showToast(`文件读取失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [callServer, showToast],
  );

  const bootstrap = useCallback(
    async (docId?: string) => {
      const data = await callServer<{
        settings: PublicSettings;
        translatorStatus: TranslatorStatus;
        recent: PaperMeta[];
        detectedVaults: string[];
        record?: PaperRecord | null;
      }>('app_bootstrap', docId ? { docId } : {});
      if (data.settings) setSettings(data.settings);
      if (data.translatorStatus) setTranslatorStatus(data.translatorStatus);
      if (data.recent) setRecent(data.recent);
      if (data.detectedVaults) setDetectedVaults(data.detectedVaults);
    },
    [callServer],
  );

  // Connect to Antigravity MCP App host (register handlers BEFORE connect!)
  useEffect(() => {
    const app = new McpApp({ name: 'Paper Pilot', version: '0.2.0' }, {});
    appRef.current = app;

    app.onhostcontextchanged = (ctx) => {
      applyThemeContext(ctx);
    };

    app.ontoolresult = (result) => {
      const sc = result.structuredContent as Record<string, unknown> | undefined;
      if (!sc) return;

      if (sc.mode === 'file_view' && sc.file && typeof sc.file === 'object') {
        const f = sc.file as { name?: string; resourceUri?: string };
        if (f.name && f.resourceUri) {
          void loadAntigravityFileView({ name: f.name, resourceUri: f.resourceUri });
        }
        return;
      }

      if (sc.mode === 'reader') {
        if (sc.settings && typeof sc.settings === 'object') {
          setSettings(sc.settings as PublicSettings);
          hydratedRef.current = true;
        }
        if (sc.translatorStatus && typeof sc.translatorStatus === 'object') {
          setTranslatorStatus(sc.translatorStatus as TranslatorStatus);
        }
        if (Array.isArray(sc.detectedVaults)) {
          setDetectedVaults(sc.detectedVaults as string[]);
        }
        if (sc.initialZotero && typeof sc.initialZotero === 'object') {
          setInitialZotero(sc.initialZotero as InitialZoteroPayload);
        }
        if (Array.isArray(sc.recent)) {
          setRecent(sc.recent as PaperMeta[]);
        }
        if (sc.record && typeof sc.record === 'object') {
          const rec = sc.record as PaperRecord;
          const initPage = typeof sc.initialPage === 'number' ? sc.initialPage : rec.lastPage || 1;
          setRecord(rec);
          setObsidianNoteExists(Boolean(sc.obsidianNoteExists));
          setCurrentPage(initPage);
          setPageInput(String(initPage));
          setShowLibrary(false);
          setShowAskPopover(false);
          setShowPresentationModal(false);
          void loadPdfByDocId(rec.meta.docId).then(() => {
            if (initPage > 1) {
              setJumpTarget({ page: initPage, seq: Date.now() });
            }
          });
        }
      }
    };

    let active = true;
    (async () => {
      try {
        await app.connect();
        if (!active) return;
        setConnected(true);
        const hostName =
          (app as unknown as { getHostVersion?: () => { name?: string } }).getHostVersion?.()?.name || '';
        if (/codex|openai|chatgpt/i.test(hostName)) {
          setHostLabel('Codex');
        } else if (/antigravity|agy/i.test(hostName)) {
          setHostLabel('AGY');
        } else {
          setHostLabel('Agent');
        }
        applyThemeContext(app.getHostContext());
        const caps = app.getHostCapabilities();
        setCanMessage(Boolean(caps?.message));
        setCanAttachContext(Boolean(caps?.updateModelContext));
        // Allow queued ontoolresult from open_paper_pilot to hydrate first; only call app_bootstrap if still needed
        await new Promise((r) => setTimeout(r, 90));
        if (active && !hydratedRef.current) {
          await bootstrap();
        }
      } catch (err) {
        console.warn('[paper-pilot] connect warning:', err);
      }
    })();

    return () => {
      active = false;
      app.ontoolresult = undefined;
      app.onhostcontextchanged = undefined;
    };
  }, [bootstrap, loadAntigravityFileView, loadPdfByDocId]);

  const openPaperRecord = useCallback(
    async (payload: Record<string, unknown>) => {
      try {
        const res = await callServer<{
          record: PaperRecord;
          obsidianNoteExists?: boolean;
          recent: PaperMeta[];
        }>(
          'app_open_paper',
          payload,
        );
        setRecord(res.record);
        setObsidianNoteExists(Boolean(res.obsidianNoteExists));
        if (res.recent) setRecent(res.recent);
        const targetPage = res.record.lastPage || 1;
        setCurrentPage(targetPage);
        setPageInput(String(targetPage));
        setShowLibrary(false);
        setShowNotes(false);
        setShowAskPopover(false);
        setShowPresentationModal(false);
        setSnipMode(false);
        await loadPdfByDocId(res.record.meta.docId);
        if (targetPage > 1) {
          setJumpTarget({ page: targetPage, seq: Date.now() });
        }
      } catch (err) {
        showToast(`打开失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [callServer, loadPdfByDocId, showToast],
  );

  const handleOpenZoteroPaper = useCallback(
    (paper: ZoteroPaperSummary) => {
      void openPaperRecord({
        pdfPath: paper.pdfPath,
        docId: paper.docId,
        source: 'zotero',
        title: paper.title,
        authors: paper.authors,
        year: paper.year,
        venue: paper.venue,
        doi: paper.doi,
        abstractText: paper.abstractText,
        zoteroKey: paper.parentKey,
        zoteroItemId: paper.parentItemId ?? paper.attachmentItemId,
        collectionNames: paper.collectionNames,
      });
    },
    [openPaperRecord],
  );

  const handleOpenLocalPdf = useCallback(
    (pdfPath: string) => {
      void openPaperRecord({ pdfPath, source: 'local' });
    },
    [openPaperRecord],
  );

  const handleOpenRecent = useCallback(
    (meta: PaperMeta) => {
      if (!meta.pdfPath) {
        showToast('该文件来自文件视图，请在工作区直接重新打开');
        return;
      }
      void openPaperRecord({
        pdfPath: meta.pdfPath,
        docId: meta.docId,
        source: meta.source,
        title: meta.title,
        authors: meta.authors,
        year: meta.year,
        venue: meta.venue,
        doi: meta.doi,
        abstractText: meta.abstractText,
        zoteroKey: meta.zoteroKey,
        zoteroItemId: meta.zoteroItemId,
        collectionNames: meta.collectionNames,
      });
    },
    [openPaperRecord, showToast],
  );

  const handleCurrentPageChange = useCallback(
    (page: number) => {
      setCurrentPage(page);
      setPageInput(String(page));
      if (!record) return;
      const docId = record.meta.docId;
      if (pageSaveTimerRef.current) window.clearTimeout(pageSaveTimerRef.current);
      pageSaveTimerRef.current = window.setTimeout(() => {
        callServer('app_update_last_page', { docId, page }).catch(() => {});
      }, 900);
    },
    [callServer, record],
  );

  const jumpToPage = useCallback(
    (page: number) => {
      const clamped = Math.max(1, Math.min(numPages || page, page));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      setJumpTarget({ page: clamped, seq: Date.now() });
    },
    [numPages],
  );

  const handlePinFolder = useCallback(
    async (folderPath: string) => {
      if (!settings) return;
      if (settings.localFolders.includes(folderPath)) {
        showToast('该文件夹已在快捷入口中');
        return;
      }
      const nextFolders = [folderPath, ...settings.localFolders].slice(0, 12);
      const res = await callServer<{ settings: PublicSettings }>('app_save_settings', {
        localFolders: nextFolders,
      });
      if (res.settings) setSettings(res.settings);
      showToast('已收藏文件夹到快捷入口');
    },
    [callServer, settings, showToast],
  );

  const handleSaveSettings = useCallback(
    async (patch: Record<string, unknown>) => {
      const res = await callServer<{
        settings: PublicSettings;
        translatorStatus: TranslatorStatus;
      }>('app_save_settings', patch);
      if (res.settings) setSettings(res.settings);
      if (res.translatorStatus) setTranslatorStatus(res.translatorStatus);
      showToast('设置已保存');
    },
    [callServer, showToast],
  );

  const handleToggleAutoTranslate = useCallback(async () => {
    const nextVal = !settings?.translator.autoTranslateOnSelect;
    setSettings((prev) =>
      prev
        ? {
            ...prev,
            translator: {
              ...prev.translator,
              autoTranslateOnSelect: nextVal,
            },
          }
        : prev,
    );
    showToast(nextVal ? '已开启划词即译（松手自动翻译）' : '已关闭划词即译（点击「翻译」触发）');
    try {
      const res = await callServer<{ settings: PublicSettings }>('app_save_settings', {
        translator: { autoTranslateOnSelect: nextVal },
      });
      if (res.settings) setSettings(res.settings);
    } catch {
      // Keep local toggle state if persistence fails transiently
    }
  }, [callServer, settings, showToast]);

  const handleTranslate = useCallback(
    async (
      text: string,
      contextSnippet: string,
      providerOverride?: TranslatorProvider,
      mathHint?: string,
    ) => {
      return callServer<{
        ok: boolean;
        translation: string;
        providerUsed: TranslatorProvider;
        modelUsed: string;
        cached?: boolean;
        latencyMs: number;
        fallbackToChat?: boolean;
        error?: string;
      }>('app_translate', {
        text,
        contextSnippet,
        ...(mathHint ? { mathHint } : {}),
        ...(providerOverride ? { providerOverride } : {}),
      });
    },
    [callServer],
  );

  const handleTranslateInChat = useCallback(
    async (sel: SelectionDraft) => {
      const app = appRef.current;
      if (!app || !record) return;
      const prompt = [
        `[Paper Pilot · 划词翻译] 论文：《${record.meta.title}》(p.${sel.page})`,
        `请直接将下面这段英文学术原文精准翻译为中文（保留数学符号与关键英文术语，无需冗长寒暄）：`,
        '',
        `> ${sel.text}`,
        sel.contextSnippet && sel.contextSnippet !== sel.text
          ? `\n（周边语境供消歧：${sel.contextSnippet.slice(0, 360)}）`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text: prompt }] });
      window.getSelection()?.removeAllRanges();
      showToast('已发给左侧 Agent 翻译');
    },
    [record, showToast],
  );

  const handleSaveHighlight = useCallback(
    async (color: HighlightColor, translation: string, note: string) => {
      if (!record || !selection) return;
      const res = await callServer<{ item: AnnotationItem }>('app_add_annotation', {
        docId: record.meta.docId,
        page: selection.page,
        color,
        selectedText: selection.text,
        translation,
        note,
        contextSnippet: selection.contextSnippet,
        rects: selection.rects,
      });
      if (res.item) {
        setRecord((prev) =>
          prev ? { ...prev, annotations: [...prev.annotations, res.item] } : prev,
        );
      }
      window.getSelection()?.removeAllRanges();
      showToast(translation ? '已保存高亮与中英对照' : '已保存高亮批注');
    },
    [callServer, record, selection, showToast],
  );

  const handleAskAgent = useCallback(
    async (question: string, sel: SelectionDraft) => {
      const app = appRef.current;
      if (!app || !record) return;
      const logged = await callServer<{ item: QaItem }>('app_add_qa', {
        docId: record.meta.docId,
        page: sel.page,
        kind: 'selection',
        selectedText: sel.text,
        contextSnippet: sel.contextSnippet,
        question,
        meaningful: true,
      });
      const qaId = logged.item?.id || '';
      if (logged.item) {
        setRecord((prev) => prev?.meta.docId === record.meta.docId && !prev.qa.some((qa) => qa.id === qaId)
          ? { ...prev, qa: [...prev.qa, logged.item] }
          : prev);
      }

      const lines = [
        `[Paper Pilot · 划词提问]`,
        `- 论文：《${record.meta.title}》 (docId: \`${record.meta.docId}\`, qaId: \`${qaId}\`, p.${sel.page})`,
        record.meta.pdfPath ? `- PDF 路径：\`${record.meta.pdfPath}\`` : '',
        `- 选中原文：`,
        `> ${sel.text}`,
        sel.contextSnippet && sel.contextSnippet !== sel.text
          ? `- 周边语境：${sel.contextSnippet.slice(0, 420)}`
          : '',
        `- 我的问题：${question}`,
        '',
        `请在回答清晰后，调用 \`record_qa_answer\`（docId=\`${record.meta.docId}\`, qaId=\`${qaId}\`）将精炼解答同步回 Paper Pilot 笔记面板。`,
      ].filter(Boolean);

      const sent = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] });
      if (sent.isError) {
        showToast('当前宿主未能发送此提问');
        return;
      }
      watchQaAnswer(record.meta.docId, qaId);
      window.getSelection()?.removeAllRanges();
      showToast('已携带原文语境发给左侧 Agent');
    },
    [callServer, record, showToast, watchQaAnswer],
  );

  const handleAskGeneral = useCallback(
    async (question: string, scope: QaScope): Promise<boolean> => {
      const app = appRef.current;
      if (!app || !record) return false;
      const logged = await callServer<{ item: QaItem }>('app_add_qa', {
        docId: record.meta.docId,
        page: currentPage,
        kind: 'general',
        scope,
        selectedText: '',
        question,
        meaningful: true,
      });
      const qaId = logged.item?.id || '';
      if (logged.item) {
        setRecord((prev) =>
          prev?.meta.docId === record.meta.docId && !prev.qa.some((qa) => qa.id === qaId)
            ? { ...prev, qa: [...prev.qa, logged.item] }
            : prev,
        );
      }

      const scopeLine =
        scope === 'page'
          ? `当前阅读第 ${currentPage} 页（请结合全文语境作答）`
          : `整篇论文（当前阅读至 p.${currentPage}）`;
      const metaBits = [
        record.meta.authors.length > 0 ? record.meta.authors.slice(0, 4).join(', ') : '',
        record.meta.venue,
        record.meta.year,
      ]
        .filter(Boolean)
        .join(' · ');
      const lines = [
        `[Paper Pilot · 全文提问]`,
        `- 论文：《${record.meta.title}》 (docId: \`${record.meta.docId}\`, qaId: \`${qaId}\`)`,
        metaBits ? `- 文献信息：${metaBits}` : '',
        `- 提问范围：${scopeLine}`,
        record.meta.pdfPath ? `- PDF 路径：\`${record.meta.pdfPath}\`` : '',
        record.meta.abstractText
          ? `- 摘要参考：${record.meta.abstractText.slice(0, 420)}`
          : '',
        `- 我的问题：${question}`,
        '',
        `如需核对论文细节请直接读取 PDF 路径（或调用 \`get_paper_reading_bundle(docId="${record.meta.docId}")\` 参考已记录的高亮与问答）。请在回答清晰后，调用 \`record_qa_answer\`（docId=\`${record.meta.docId}\`, qaId=\`${qaId}\`）将精炼解答同步回 Paper Pilot 笔记面板。`,
      ].filter(Boolean);

      const sent = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] });
      if (sent.isError) {
        showToast('当前宿主未能发送此提问');
        return false;
      }
      watchQaAnswer(record.meta.docId, qaId);
      showToast('已发给左侧 Agent，解答将自动同步进阅读问答');
      return true;
    },
    [callServer, currentPage, record, showToast, watchQaAnswer],
  );

  const handleAttachContext = useCallback(
    async (sel: SelectionDraft) => {
      const app = appRef.current;
      if (!app || !record) return;
      const text = [
        `[Paper Pilot 选中片段] 《${record.meta.title}》 (docId: ${record.meta.docId}, p.${sel.page})`,
        record.meta.pdfPath ? `PDF: ${record.meta.pdfPath}` : '',
        `原文：${sel.text}`,
      ]
        .filter(Boolean)
        .join('\n');
      await app.updateModelContext({ content: [{ type: 'text', text }] });
      window.getSelection()?.removeAllRanges();
      showToast('已挂入左侧输入框上下文');
    },
    [record, showToast],
  );

  const handleSnipCaptured = useCallback((page: number, dataUrl: string) => {
    setSnipMode(false);
    setPendingSnip({
      page,
      dataUrl,
      question: SNIP_QUICK_QUESTIONS[0],
      sending: false,
    });
  }, []);

  const handleSubmitSnip = useCallback(
    async (overrideQuestion?: string) => {
      const app = appRef.current;
      if (!app || !record || !pendingSnip) return;
      const q = (overrideQuestion ?? pendingSnip.question).trim() || SNIP_QUICK_QUESTIONS[0];
      setPendingSnip((prev) => (prev ? { ...prev, sending: true } : null));
      try {
        const saved = await callServer<{ snipPath: string }>('app_save_snip', {
          docId: record.meta.docId,
          page: pendingSnip.page,
          dataUrl: pendingSnip.dataUrl,
        });
        const logged = await callServer<{ item: QaItem }>('app_add_qa', {
          docId: record.meta.docId,
          page: pendingSnip.page,
          kind: 'snip',
          selectedText: '',
          question: q,
          snipPath: saved.snipPath,
          meaningful: true,
        });
        const qaId = logged.item?.id || '';
        if (logged.item) {
          setRecord((prev) => prev?.meta.docId === record.meta.docId && !prev.qa.some((qa) => qa.id === qaId)
            ? { ...prev, qa: [...prev.qa, logged.item] }
            : prev);
        }
        const msg = [
          `[Paper Pilot · 公式/图表框选提问]`,
          `- 论文：《${record.meta.title}》 (docId: \`${record.meta.docId}\`, qaId: \`${qaId}\`, p.${pendingSnip.page})`,
          `- 框选截图路径：\`${saved.snipPath}\`（请直接用 \`read_file\` 查看该图片）`,
          `- 我的问题：${q}`,
          '',
          `请在解读完成后，调用 \`record_qa_answer\`（docId=\`${record.meta.docId}\`, qaId=\`${qaId}\`）将精炼结论同步回 Paper Pilot 笔记面板。`,
        ].join('\n');
        const sent = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] });
        if (sent.isError) throw new Error('当前宿主未能发送此提问');
        watchQaAnswer(record.meta.docId, qaId);
        setPendingSnip(null);
        showToast('公式截图已发送给左侧 Agent');
      } catch (err) {
        setPendingSnip((prev) => (prev ? { ...prev, sending: false } : null));
        showToast(`发送失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [callServer, pendingSnip, record, showToast, watchQaAnswer],
  );

  const handleUpdateAnnotation = useCallback(
    async (
      id: string,
      patch: { translation?: string; note?: string; color?: AnnotationItem['color'] },
    ) => {
      if (!record) return;
      const res = await callServer<{ item: AnnotationItem }>('app_update_annotation', {
        docId: record.meta.docId,
        annotationId: id,
        ...patch,
      });
      if (res.item) {
        setRecord((prev) =>
          prev
            ? {
                ...prev,
                annotations: prev.annotations.map((a) => (a.id === id ? res.item : a)),
              }
            : prev,
        );
      }
    },
    [callServer, record],
  );

  const handleDeleteAnnotation = useCallback(
    async (id: string) => {
      if (!record) return;
      await callServer('app_delete_annotation', { docId: record.meta.docId, annotationId: id });
      setRecord((prev) =>
        prev ? { ...prev, annotations: prev.annotations.filter((a) => a.id !== id) } : prev,
      );
      showToast('已删除批注');
    },
    [callServer, record, showToast],
  );

  const handleTranslateAnnotation = useCallback(
    async (ann: AnnotationItem) => {
      const res = await handleTranslate(ann.selectedText, ann.contextSnippet);
      if (res.ok && res.translation) {
        await handleUpdateAnnotation(ann.id, { translation: res.translation });
        showToast('已补全中文对照');
      } else {
        showToast(res.error || '翻译失败，请检查翻译设置');
      }
    },
    [handleTranslate, handleUpdateAnnotation, showToast],
  );

  const handleToggleQaMeaningful = useCallback(
    async (qa: QaItem) => {
      if (!record) return;
      const res = await callServer<{ item: QaItem }>('app_update_qa', {
        docId: record.meta.docId,
        qaId: qa.id,
        meaningful: !qa.meaningful,
      });
      if (res.item) {
        setRecord((prev) =>
          prev ? { ...prev, qa: prev.qa.map((q) => (q.id === qa.id ? res.item : q)) } : prev,
        );
      }
    },
    [callServer, record],
  );

  const handleDeleteQa = useCallback(
    async (id: string) => {
      if (!record) return;
      await callServer('app_delete_qa', { docId: record.meta.docId, qaId: id });
      setRecord((prev) => (prev ? { ...prev, qa: prev.qa.filter((q) => q.id !== id) } : prev));
    },
    [callServer, record],
  );

  const handleSynthesizeObsidian = useCallback(async () => {
    const app = appRef.current;
    if (!app || !record) return;
    const targetHint = settings?.obsidian.vaultDir
      ? `${settings.obsidian.vaultDir}${settings.obsidian.notesSubdir ? `/${settings.obsidian.notesSubdir}` : ''}`
      : '（请先检查 get_paper_reading_bundle 中的 Obsidian Vault 路径）';
    const msg = [
      `[Paper Pilot · 整理 Obsidian 阅读笔记]`,
      `请使用 \`paper-pilot\` 流程为《${record.meta.title}》(docId: \`${record.meta.docId}\`) 整理并写入 Obsidian 笔记：`,
      `1. 调用 \`get_paper_reading_bundle(docId="${record.meta.docId}")\` 读取论文元数据、全部高亮批注和划词问答。`,
      `2. 在笔记开头撰写精炼的「核心摘要」（研究问题、核心方法/洞察、关键结论与个人关注点，结合高亮批注与本会话讨论提炼）。`,
      `3. 保留全部高亮批注的「原文 + 中文对照 + 我的批注」（如有缺失译文请顺手补齐学术中译）。`,
      `4. 筛选并提炼有价值的「阅读问答精选」（结合本会话中的讨论补全尚未同步的解答）。`,
      `5. 调用 \`save_obsidian_note\` 写入目录：\`${targetHint}\`。`,
    ].join('\n');
    await app.sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] });
    setShowNotes(false);
    showToast('已发给左侧 Agent 整理并写入 Obsidian');
  }, [record, settings, showToast]);

  const handleOpenPresentationModal = useCallback(() => {
    setShowAskPopover(false);
    setShowPresentationModal(true);
    void handleRefreshRecord(true);
  }, [handleRefreshRecord]);

  const handleSaveTemplates = useCallback(
    async (templates: PresentationTemplatePreset[], defaultTemplateId: string) => {
      const res = await callServer<{ settings: PublicSettings }>('app_save_settings', {
        presentation: { templates, defaultTemplateId },
      });
      if (res.settings) setSettings(res.settings);
      showToast('已更新常用 PPT 模板预设');
    },
    [callServer, showToast],
  );

  const handleGeneratePresentation = useCallback(
    async (opts: PresentationRequestOptions) => {
      const app = appRef.current;
      if (!app || !record) return;
      const pptSettings = settings?.presentation || DEFAULT_PRESENTATION_SETTINGS;
      const hasObsidianNote = Boolean(record.lastObsidianPath && obsidianNoteExists);
      const snipCount = record.qa.filter((item) => Boolean(item.snipPath)).length;
      const targetHint = settings?.obsidian.vaultDir
        ? `${settings.obsidian.vaultDir}${settings.obsidian.notesSubdir ? `/${settings.obsidian.notesSubdir}` : ''}`
        : '（请先检查 get_paper_reading_bundle 中的 Obsidian Vault 路径）';

      const scenarioTextMap = {
        group_meeting: '组会精读汇报（结构建议：研究痛点与背景 → 核心方法与公式直觉 → 实验结果与消融 → 局限性与对本组研究的启发）',
        quick_share: '5–8 分钟快速论文分享（节奏紧凑，聚焦核心问题、关键创新与主结论）',
        deep_dive: '深度方法拆解 / Journal Club（侧重理论框架、核心公式推导、算法细节与批判性讨论）',
      } as const;

      const skillDirective =
        pptSettings.skillMode === 'ppt-master'
          ? '请使用 `ppt-master` Skill（先读取其 `SKILL.md` 并严格按其路由与执行纪律推进）。'
          : pptSettings.skillMode === 'custom' && pptSettings.customSkillName.trim()
            ? `请优先使用 \`${pptSettings.customSkillName.trim()}\` Skill 制作 PPT；若当前环境未安装该 Skill，再检查是否已安装 \`ppt-master\` 或其他 PPT Skill。`
            : '请优先使用当前环境已安装的 `ppt-master` Skill（先读取其 `SKILL.md` 并严格按其路由与门控推进）；若未安装 `ppt-master`，可调用其他已安装的 PPT Skill，或在说明安装方式后先输出逐页组会大纲 Markdown 兜底。';

      const generateModeDirective =
        opts.generateMode === 'quick'
          ? 'Quick 快速出稿模式（explicit quick/fast generate intent：若使用 `ppt-master`，请直接走 `quick-generate` 快速输出可编辑 `.pptx`，跳过策略确认环节）。'
          : 'Default 精雕规划模式（若使用 `ppt-master`，请按 `generate-pptx` 完整规划与确认门控分步推进，并在大纲/版式确认后导出可编辑 `.pptx`）。';

      const selectedTemplate = opts.selectedTemplate;
      const isNativeFill =
        selectedTemplate?.kind === 'pptx' && opts.pptxStrategy === 'fill_native';

      const modeDirective = isNativeFill
        ? '原生模板填入模式（保留该 `.pptx` 模板的原版母版、Logo 与页面视觉，将论文笔记精准填入、重排或复用契合版式；若使用 `ppt-master`，请直接走 `Edit Native PPTX` 路由，切勿从零重画）。'
        : selectedTemplate?.kind === 'pptx'
          ? `参考模板风格重做模式（提取该 \`.pptx\` 的配色与学术视觉气质重新设计每一页；${generateModeDirective}）`
          : generateModeDirective;

      const steps: string[] = [];
      if (hasObsidianNote) {
        steps.push(
          `1. 使用 \`read_file\` 读取已写好的 Obsidian 笔记 \`${record.lastObsidianPath}\` 作为 PPT 主干内容（保留用户的核心摘要与手写思考），同时调用 \`get_paper_reading_bundle(docId="${record.meta.docId}")\` 获取完整文献元数据、批注与素材清单。`,
        );
      } else if (opts.writeObsidianFirst) {
        steps.push(
          `1. **先写入 Obsidian 笔记**：先按 \`paper-pilot\` 流程调用 \`get_paper_reading_bundle(docId="${record.meta.docId}")\`，提炼「核心摘要」并保留全部高亮批注与精选问答，调用 \`save_obsidian_note\` 写入目录 \`${targetHint}\`；随后紧接着以这份刚生成的 Markdown 笔记作为主源素材制作 PPT。`,
        );
      } else {
        steps.push(
          `1. 调用 \`get_paper_reading_bundle(docId="${record.meta.docId}")\` 获取论文元数据、高亮批注、阅读问答与摘要草稿，并直接结合原文 PDF 起稿制作 PPT（本次无需先导出 Obsidian 笔记）。`,
        );
      }
      steps.push(`2. ${skillDirective}`);
      steps.push(
        `3. 汇报要求：场景=${scenarioTextMap[opts.scenario]}；目标页数=${opts.slideRange} 页；语言=${opts.language}；制作模式=${modeDirective}`,
      );
      if (opts.includeSnips && snipCount > 0) {
        steps.push(
          `4. 配图素材：本次阅读共框选保存了 ${snipCount} 张公式/图表截图，请从 \`get_paper_reading_bundle\` 返回的 \`snipAssets\` 中择优嵌入对应页面（如需更清晰原图可结合原文 PDF 核对）。`,
        );
      }
      if (selectedTemplate) {
        if (selectedTemplate.kind === 'pptx') {
          steps.push(
            isNativeFill
              ? `- 指定学校/课题组原生 PPTX 模板：「${selectedTemplate.name}」\`${selectedTemplate.path}\`（作为原生母本填入本次论文笔记，保留原模板视觉设计）。`
              : `- 风格参考 PPTX 模板：「${selectedTemplate.name}」\`${selectedTemplate.path}\`（参考其品牌配色与风格重新生成页面）。`,
          );
        } else {
          steps.push(
            `- 指定模板工作区根目录：「${selectedTemplate.name}」\`${selectedTemplate.path}\`（请直接消费该工作区根目录，不要截断到内部 \`templates/\` 子目录）。`,
          );
        }
      }
      if (opts.extraFocus) {
        steps.push(`- 本次汇报额外侧重点：${opts.extraFocus}`);
      }

      const lines = [
        `[Paper Pilot · 基于笔记生成汇报 PPT]`,
        `- 论文：《${record.meta.title}》 (docId: \`${record.meta.docId}\`)`,
        record.meta.pdfPath ? `- 原文 PDF：\`${record.meta.pdfPath}\`` : '',
        hasObsidianNote ? `- Obsidian 笔记：\`${record.lastObsidianPath}\`` : '',
        selectedTemplate ? `- 选用 PPT 模板：「${selectedTemplate.name}」(\`${selectedTemplate.path}\`)` : '',
        '',
        ...steps,
      ].filter(Boolean);

      const sent = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] });
      if (sent.isError) {
        showToast('当前宿主未能发送 PPT 生成请求');
        return;
      }
      setShowPresentationModal(false);
      setShowNotes(false);
      showToast('已发给左侧 Agent 启动组会 PPT 制作流程');
    },
    [obsidianNoteExists, record, settings, showToast],
  );

  const handleExportRawObsidian = useCallback(async () => {
    if (!record) return;
    try {
      const res = await callServer<{ outputPath: string }>('app_export_obsidian_raw', {
        docId: record.meta.docId,
      });
      await handleRefreshRecord(true);
      setObsidianNoteExists(true);
      setRecord((prev) => prev?.meta.docId === record.meta.docId
        ? { ...prev, lastObsidianPath: res.outputPath }
        : prev);
      showToast(`已写入 Obsidian：${baseName(res.outputPath)}`);
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [callServer, handleRefreshRecord, record, showToast]);

  const handleOpenObsidianFile = useCallback(
    async (filePath: string) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const uri = toFileUri(filePath);
        const result = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          } as unknown as Parameters<McpApp['request']>[0],
          z.object({ isError: z.boolean().optional() }).passthrough(),
        );
        if (result.isError) {
          await navigator.clipboard?.writeText(filePath);
          showToast('已复制笔记路径（当前视图不支持打开文件标签）');
        }
      } catch {
        await navigator.clipboard?.writeText(filePath).catch(() => {});
        showToast(`已复制路径：${baseName(filePath)}`);
      }
    },
    [showToast],
  );

  const handlePageInputSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed) && parsed >= 1) {
      jumpToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div className="pl-shell">
      {record ? (
        <>
          <header className="pl-toolbar">
            <div className="pl-toolbar-group" style={{ flex: '1 1 0', overflow: 'hidden' }}>
              <button
                className={`pl-btn ${showLibrary ? 'pl-btn-active' : ''}`}
                title="切换论文（Zotero / 本地目录）"
                onClick={() => {
                  setShowNotes(false);
                  setShowLibrary((v) => !v);
                }}
              >
                <Library size={14} /> 书库
              </button>
              <span className="pl-toolbar-title" title={record.meta.title}>
                {record.meta.title}
              </span>
            </div>

            <div className="pl-toolbar-group">
              <button
                className="pl-btn pl-btn-icon"
                disabled={currentPage <= 1}
                title="上一页"
                onClick={() => jumpToPage(currentPage - 1)}
              >
                <ChevronLeft size={14} />
              </button>
              <form className="pl-page-jump" onSubmit={handlePageInputSubmit}>
                <input
                  className="pl-page-input"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  aria-label="当前页码"
                />
                <span>/ {numPages || '–'}</span>
              </form>
              <button
                className="pl-btn pl-btn-icon"
                disabled={numPages > 0 && currentPage >= numPages}
                title="下一页"
                onClick={() => jumpToPage(currentPage + 1)}
              >
                <ChevronRight size={14} />
              </button>

              <div className="pl-divider-v" />

              <button
                className="pl-btn pl-btn-icon"
                title="缩小"
                onClick={() => setScale((s) => Math.max(0.55, +(s - 0.15).toFixed(2)))}
              >
                <Minus size={13} />
              </button>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11.5,
                  minWidth: 38,
                  textAlign: 'center',
                  color: 'var(--text-secondary)',
                }}
              >
                {Math.round(scale * 100)}%
              </span>
              <button
                className="pl-btn pl-btn-icon"
                title="放大"
                onClick={() => setScale((s) => Math.min(2.4, +(s + 0.15).toFixed(2)))}
              >
                <Plus size={13} />
              </button>
            </div>

            <div className="pl-toolbar-group">
              <button
                className={`pl-btn ${settings?.translator.autoTranslateOnSelect ? 'pl-btn-active' : ''}`}
                title={
                  settings?.translator.autoTranslateOnSelect
                    ? '划词即译已开启（选中文本松手自动翻译，点击关闭）'
                    : '开启划词即译（选中文本松手自动翻译；默认关闭防误耗付费 API 额度）'
                }
                onClick={() => void handleToggleAutoTranslate()}
              >
                <Zap size={13} /> 划词即译
              </button>

              <button
                className={`pl-btn ${showAskPopover ? 'pl-btn-active' : ''}`}
                disabled={!canMessage}
                title={canMessage ? '免划词直接向左侧 Agent 提问整篇论文或当前页，回答自动收录进笔记' : '仅在对话侧边栏中可用'}
                onClick={() => {
                  setSelection(null);
                  setSnipMode(false);
                  setShowLibrary(false);
                  setShowAskPopover((v) => !v);
                }}
              >
                <MessageSquarePlus size={14} /> 问论文
              </button>

              <button
                className={`pl-btn ${snipMode ? 'pl-btn-active' : ''}`}
                disabled={!canMessage}
                title={canMessage ? '拖拽框选公式或图表，截图发给左侧 Agent 解读' : '仅在对话侧边栏中可用'}
                onClick={() => {
                  setSelection(null);
                  setShowAskPopover(false);
                  setSnipMode((v) => !v);
                }}
              >
                <Scissors size={14} /> 框选公式
              </button>

              <button
                className={`pl-btn ${showNotes ? 'pl-btn-active' : ''}`}
                title="查看批注、阅读问答、导出 Obsidian 或生成组会 PPT"
                onClick={() => {
                  setShowLibrary(false);
                  setShowAskPopover(false);
                  setShowNotes((v) => !v);
                }}
              >
                <NotebookPen size={14} />
                笔记
                <span className="pl-badge">{record.annotations.length + record.qa.length}</span>
              </button>

              <button
                className="pl-btn pl-btn-icon"
                title="设置翻译引擎、Zotero 与 Obsidian"
                onClick={() => setShowSettings(true)}
              >
                <Settings size={14} />
              </button>
            </div>
          </header>

          <main className="pl-stage">
            <PdfViewport
              pdfBytes={pdfBytes}
              loadingProgress={loadingProgress}
              scale={scale}
              initialPage={currentPage}
              jumpTarget={jumpTarget}
              annotations={record.annotations}
              snipMode={snipMode}
              onExitSnipMode={() => setSnipMode(false)}
              onNumPages={setNumPages}
              onCurrentPageChange={handleCurrentPageChange}
              onTextSelected={setSelection}
              onClearSelection={() => setSelection(null)}
              onHighlightClick={() => setShowNotes(true)}
              onSnipCaptured={handleSnipCaptured}
            />

            {showAskPopover && (
              <AskPaperPopover
                paperTitle={record.meta.title}
                currentPage={currentPage}
                hostLabel={hostLabel}
                canMessage={canMessage}
                onAsk={handleAskGeneral}
                onClose={() => setShowAskPopover(false)}
              />
            )}

            {selection && (
              <SelectionPopover
                selection={selection}
                settings={settings}
                translatorStatus={translatorStatus}
                hostLabel={hostLabel}
                canMessage={canMessage}
                canAttachContext={canAttachContext}
                autoTranslate={Boolean(settings?.translator.autoTranslateOnSelect)}
                onTranslate={handleTranslate}
                onTranslateInChat={handleTranslateInChat}
                onSaveHighlight={handleSaveHighlight}
                onAskAgent={handleAskAgent}
                onAttachContext={handleAttachContext}
                onOpenSettings={() => setShowSettings(true)}
                onClose={() => setSelection(null)}
              />
            )}

            {showLibrary && (
              <>
                <div className="pl-drawer-backdrop" onClick={() => setShowLibrary(false)} />
                <aside className="pl-drawer pl-drawer-left">
                  <div className="pl-drawer-head">
                    <div className="pl-drawer-title">
                      <BookOpen size={14} /> 论文书库
                    </div>
                    <button
                      className="pl-btn pl-btn-icon"
                      onClick={() => setShowLibrary(false)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <LibraryPanel
                    callServer={callServer}
                    settings={settings}
                    recent={recent}
                    initialZotero={initialZotero}
                    onOpenZoteroPaper={handleOpenZoteroPaper}
                    onOpenLocalPdf={handleOpenLocalPdf}
                    onOpenRecent={handleOpenRecent}
                    onPinFolder={handlePinFolder}
                    onOpenSettings={() => setShowSettings(true)}
                  />
                </aside>
              </>
            )}

            {showNotes && (
              <NotesDrawer
                record={record}
                currentPage={currentPage}
                hostLabel={hostLabel}
                canMessage={canMessage}
                obsidianConfigured={Boolean(settings?.obsidian.vaultDir)}
                obsidianNoteExists={obsidianNoteExists}
                onClose={() => setShowNotes(false)}
                onJumpToPage={jumpToPage}
                onUpdateAnnotation={handleUpdateAnnotation}
                onDeleteAnnotation={handleDeleteAnnotation}
                onTranslateAnnotation={handleTranslateAnnotation}
                onAskGeneral={handleAskGeneral}
                onToggleQaMeaningful={handleToggleQaMeaningful}
                onDeleteQa={handleDeleteQa}
                onRefreshRecord={() => handleRefreshRecord()}
                onOpenQaTab={() => void handleRefreshRecord(true)}
                onSynthesizeObsidian={handleSynthesizeObsidian}
                onOpenPresentationModal={handleOpenPresentationModal}
                onExportRawObsidian={handleExportRawObsidian}
                onOpenObsidianFile={handleOpenObsidianFile}
                onOpenSettings={() => setShowSettings(true)}
              />
            )}
          </main>
        </>
      ) : (
        <main className="pl-stage">
          {connected ? (
            <LibraryPanel
              callServer={callServer}
              settings={settings}
              recent={recent}
              initialZotero={initialZotero}
              onOpenZoteroPaper={handleOpenZoteroPaper}
              onOpenLocalPdf={handleOpenLocalPdf}
              onOpenRecent={handleOpenRecent}
              onPinFolder={handlePinFolder}
              onOpenSettings={() => setShowSettings(true)}
              isHome
            />
          ) : (
            <div className="pl-empty" style={{ margin: 'auto' }}>
              正在连接 Paper Pilot 服务...
            </div>
          )}
        </main>
      )}

      {pendingSnip && (
        <div
          className="pl-modal-backdrop"
          onClick={() => !pendingSnip.sending && setPendingSnip(null)}
        >
          <div className="pl-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pl-drawer-head">
              <div className="pl-drawer-title">
                <Scissors size={14} /> 发送公式/图表截图给 Agent (p.{pendingSnip.page})
              </div>
              <button
                className="pl-btn pl-btn-icon"
                disabled={pendingSnip.sending}
                onClick={() => setPendingSnip(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="pl-drawer-body">
              <div
                style={{
                  border: '1px solid var(--border-primary)',
                  borderRadius: 8,
                  padding: 8,
                  background: '#ffffff',
                  textAlign: 'center',
                  maxHeight: 240,
                  overflow: 'auto',
                }}
              >
                <img
                  src={pendingSnip.dataUrl}
                  alt="框选公式截图"
                  style={{ maxWidth: '100%', height: 'auto', display: 'inline-block' }}
                />
              </div>

              <div className="pl-chips">
                {SNIP_QUICK_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    className="pl-chip"
                    disabled={pendingSnip.sending}
                    onClick={() => setPendingSnip((prev) => (prev ? { ...prev, question: q } : null))}
                  >
                    {q}
                  </button>
                ))}
              </div>

              <textarea
                className="pl-textarea"
                value={pendingSnip.question}
                onChange={(e) =>
                  setPendingSnip((prev) => (prev ? { ...prev, question: e.target.value } : null))
                }
                placeholder="输入你对这个公式或图表的问题..."
              />
            </div>
            <div className="pl-drawer-foot" style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <button
                className="pl-btn pl-btn-outline"
                disabled={pendingSnip.sending}
                onClick={() => setPendingSnip(null)}
              >
                取消
              </button>
              <button
                className="pl-btn pl-btn-primary"
                disabled={pendingSnip.sending}
                onClick={() => void handleSubmitSnip()}
              >
                <Send size={13} /> {pendingSnip.sending ? '发送中...' : '发给左侧 Agent'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPresentationModal && record && (
        <PresentationModal
          record={record}
          obsidianNoteExists={obsidianNoteExists}
          obsidianConfigured={Boolean(settings?.obsidian.vaultDir)}
          presentationSettings={settings?.presentation || DEFAULT_PRESENTATION_SETTINGS}
          hostLabel={hostLabel}
          canMessage={canMessage}
          callServer={callServer}
          onSaveTemplates={handleSaveTemplates}
          onSubmit={handleGeneratePresentation}
          onOpenSettings={() => setShowSettings(true)}
          onClose={() => setShowPresentationModal(false)}
        />
      )}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          translatorStatus={translatorStatus}
          detectedVaults={detectedVaults}
          callServer={callServer}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {toast && <div className="pl-toast">{toast}</div>}
    </div>
  );
};
