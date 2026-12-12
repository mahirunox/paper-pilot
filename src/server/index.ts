import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Avoid ~1-2s IPv6 Happy Eyeballs fallback delays on macOS/proxy setups for external translation APIs
dns.setDefaultResultOrder('ipv4first');
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import {
  browseLocalDirectory,
  browseTemplateDirectory,
  expandUserPath,
  inspectTemplatePath,
  openLocalPdf,
  readPdfChunkByDocId,
  searchLocalPdfs,
} from './library.js';
import { writeObsidianNote } from './obsidian.js';
import {
  addAnnotation,
  addQaItem,
  computeDocId,
  deleteAnnotation,
  deleteQaItem,
  detectObsidianVaults,
  getPublicSettings,
  listRecentPapers,
  loadPaperRecord,
  savePaperRecord,
  saveSettings,
  saveSnipPng,
  updateAnnotation,
  updateQaItem,
  upsertPaperMeta,
} from './store.js';
import { getTranslatorStatus, translateText, warmTranslatorConnections } from './translator.js';
import { queryZoteroLibrary } from './zotero.js';

const APP_URI = 'ui://paper-pilot/app.html';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let cachedAppHtml: { stamp: string; html: string } | null = null;

function loadAppHtml(): string {
  const override = process.env.PAPER_PILOT_APP_HTML || process.env.PAPER_LENS_APP_HTML;
  const candidates = [
    override,
    path.join(__dirname, 'app.html'),
    path.join(__dirname, 'index.html'),
    path.join(__dirname, '..', 'dist', 'app.html'),
    path.join(__dirname, '..', 'dist', 'index.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const stat = fs.statSync(candidate);
      const stamp = `${candidate}:${stat.mtimeMs}:${stat.size}`;
      if (cachedAppHtml && cachedAppHtml.stamp === stamp) {
        return cachedAppHtml.html;
      }
      const html = fs.readFileSync(candidate, 'utf8');
      cachedAppHtml = { stamp, html };
      return html;
    }
  }
  return `<!doctype html><html><body><p>Paper Pilot UI bundle not found. Run <code>npm run build</code>.</p></body></html>`;
}

function okResult(text: string, structured?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
    structuredContent: { ok: false, error: message },
  };
}

const server = new McpServer(
  {
    name: 'paper-pilot',
    version: '0.2.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  },
);

// 1. Register single-file UI resource
registerAppResource(
  server,
  'Paper Pilot Reader',
  APP_URI,
  {
    description: 'Interactive scholarly PDF reader with Zotero/local library, selection translate/ask, formula snipping, and Obsidian synthesis.',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// 2. Primary side-panel & full-page entrypoint tool (callable by Agent AND opened from "+" menu / sidebar)
registerAppTool(
  server,
  'open_paper_pilot',
  {
    title: 'Paper Pilot',
    description:
      'Open Paper Pilot interactive PDF reader in the side panel (Antigravity or Codex Desktop App) or inline MCP App view. Optionally pass a local pdfPath or a zoteroQuery to immediately open a specific paper; omit arguments to open the reader with Zotero/local library and recent papers.',
    inputSchema: {
      pdfPath: z.string().optional().describe('Absolute or ~-relative path to a local PDF file to open immediately.'),
      zoteroQuery: z.string().optional().describe('Search keyword to open the top matching PDF from the user Zotero library.'),
      page: z.number().int().min(1).optional().describe('Optional initial page number to jump to.'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Paper Pilot' },
          { type: 'global', title: 'Paper Pilot' },
        ],
      },
      'openai/ui': {
        entrypoints: [
          { type: 'thread' },
          { type: 'global' },
        ],
      },
    },
  },
  async (args) => {
    try {
      let record = null;
      if (args.pdfPath && args.pdfPath.trim()) {
        record = openLocalPdf(args.pdfPath.trim());
      } else if (args.zoteroQuery && args.zoteroQuery.trim()) {
        const zRes = await queryZoteroLibrary({ query: args.zoteroQuery.trim(), limit: 5 });
        const hit = zRes.papers.find((p) => p.exists) || zRes.papers[0];
        if (hit && hit.exists) {
          record = openLocalPdf(hit.pdfPath, {
            docId: hit.docId,
            source: 'zotero',
            title: hit.title,
            authors: hit.authors,
            year: hit.year,
            venue: hit.venue,
            doi: hit.doi,
            abstractText: hit.abstractText,
            zoteroKey: hit.parentKey,
            zoteroItemId: hit.parentItemId ?? hit.attachmentItemId,
            collectionNames: hit.collectionNames,
          });
        }
      }

      if (record && args.page) {
        record.lastPage = args.page;
        savePaperRecord(record);
      }

      const recent = listRecentPapers(15);
      const settings = getPublicSettings();
      const translatorStatus = await getTranslatorStatus();
      const detectedVaults = detectObsidianVaults();
      const initialZotero = record ? null : await queryZoteroLibrary({ limit: 60 });
      // Pre-warm translator keep-alive TCP/TLS sockets in the background
      warmTranslatorConnections();
      const summaryLine = record
        ? `Opened "${record.meta.title}" (docId: ${record.meta.docId}, annotations: ${record.annotations.length}, Q&A: ${record.qa.length}) in Paper Pilot.`
        : `Opened Paper Pilot reader (${recent.length} recent papers available).`;

      return okResult(summaryLine, {
        mode: 'reader',
        record,
        obsidianNoteExists: Boolean(record?.lastObsidianPath && fs.existsSync(record.lastObsidianPath)),
        initialPage: args.page || record?.lastPage || 1,
        recent,
        settings,
        translatorStatus,
        detectedVaults,
        initialZotero,
      });
    } catch (err) {
      return errResult(`Failed to open Paper Pilot: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
);

// 3. Dedicated custom PDF file viewer entrypoint (host-invoked when user opens any .pdf file in workspace)
registerAppTool(
  server,
  'view_pdf_file',
  {
    title: 'Paper Pilot PDF Viewer',
    description: 'Custom file viewer entrypoint for .pdf files opened directly from Antigravity.',
    inputSchema: {
      file: z
        .object({
          name: z.string(),
          resourceUri: z.string(),
        })
        .optional(),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'file', title: 'Paper Pilot', extensions: ['.pdf'] },
        ],
      },
      'openai/ui': {
        entrypoints: [
          { type: 'file', extensions: ['.pdf'] },
        ],
      },
    },
  },
  async (args) => {
    const file = args.file;
    return okResult(
      file ? `Viewing PDF file ${file.name} in Paper Pilot.` : 'Opened Paper Pilot PDF viewer.',
      {
        mode: 'file_view',
        file: file || null,
      },
    );
  },
);

// 4. Model-visible helper tools for Agent collaboration & Obsidian synthesis
server.registerTool(
  'get_paper_reading_bundle',
  {
    title: 'Get Paper Reading Bundle',
    description:
      'Retrieve paper metadata, all user highlights (with EN original text, ZH translations, and comments), reading Q&A history, and Obsidian export target settings for a paper in Paper Pilot.',
    inputSchema: {
      docId: z.string().optional().describe('Paper docId. Omit to use the most recently opened paper.'),
    },
  },
  async (args) => {
    let docId = args.docId?.trim();
    if (!docId) {
      const recent = listRecentPapers(1);
      docId = recent[0]?.docId;
    }
    if (!docId) {
      return errResult('当前尚未在 Paper Pilot 中打开过论文。');
    }
    const record = loadPaperRecord(docId);
    if (!record) {
      return errResult(`未找到 docId=${docId} 对应的论文阅读记录。`);
    }
    const settings = getPublicSettings();
    const obsidianNoteExists = Boolean(record.lastObsidianPath && fs.existsSync(record.lastObsidianPath));
    const snipAssets = record.qa
      .filter((item) => item.snipPath && fs.existsSync(item.snipPath))
      .map((item) => ({
        qaId: item.id,
        page: item.page,
        question: item.question,
        snipPath: item.snipPath!,
        meaningful: item.meaningful,
      }));
    const defaultTemplateRaw = settings.presentation.templates.find(
      (t) => t.id === settings.presentation.defaultTemplateId,
    );
    const defaultTemplate = defaultTemplateRaw
      ? {
          ...defaultTemplateRaw,
          resolvedPath: expandUserPath(defaultTemplateRaw.path),
          exists: fs.existsSync(expandUserPath(defaultTemplateRaw.path)),
        }
      : null;
    const bundle = {
      meta: record.meta,
      annotations: record.annotations,
      qa: record.qa,
      summaryDraft: record.summaryDraft,
      lastObsidianPath: record.lastObsidianPath,
      obsidianNoteExists,
      snipAssets,
      obsidianSettings: settings.obsidian,
      presentationSettings: settings.presentation,
      defaultTemplate,
      detectedObsidianVaults: detectObsidianVaults(),
    };
    return okResult(JSON.stringify(bundle, null, 2), bundle);
  },
);

server.registerTool(
  'record_qa_answer',
  {
    title: 'Record Q&A Answer',
    description:
      'Sync a concise, structured academic answer back into a Paper Pilot reading Q&A entry so it appears in the side panel and gets included in the final Obsidian note.',
    inputSchema: {
      docId: z.string().describe('Paper docId.'),
      qaId: z.string().optional().describe('Existing Q&A item ID to update. If omitted, creates a new Q&A entry.'),
      page: z.number().int().min(1).optional().describe('Page number (used when creating a new Q&A item).'),
      kind: z.enum(['selection', 'snip', 'general']).optional().describe('Question origin when creating a new Q&A item.'),
      scope: z.enum(['paper', 'page']).optional().describe('Scope for general paper questions (paper = whole paper, page = current page).'),
      selectedText: z.string().optional().describe('Original quoted passage (used when creating a new Q&A item).'),
      question: z.string().optional().describe('User question (used when creating or refining a Q&A item).'),
      answer: z.string().describe('Concise, rigorous answer (Markdown & LaTeX supported).'),
      meaningful: z.boolean().optional().describe('Whether to include this Q&A in the final Obsidian reading note.'),
    },
  },
  async (args) => {
    try {
      const hasSelected = Boolean(args.selectedText && args.selectedText.trim());
      const item = args.qaId
        ? updateQaItem(args.docId, args.qaId, {
            answer: args.answer,
            question: args.question,
            meaningful: args.meaningful,
          })
        : addQaItem(args.docId, {
            page: args.page || 1,
            kind: args.kind || (hasSelected ? 'selection' : 'general'),
            scope: args.scope || (hasSelected ? undefined : args.page ? 'page' : 'paper'),
            selectedText: args.selectedText || '',
            question: args.question || '阅读提问',
            answer: args.answer,
            meaningful: args.meaningful ?? true,
          });
      return okResult(`Recorded Q&A answer (${item.id}) for docId=${args.docId}.`, { ok: true, item });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

server.registerTool(
  'save_obsidian_note',
  {
    title: 'Save Obsidian Reading Note',
    description:
      'Write the synthesized Obsidian Markdown reading note (with YAML frontmatter, Core Summary at top, bilingual EN/ZH highlights & annotations, and meaningful Q&A) to the configured Obsidian vault or custom target directory.',
    inputSchema: {
      docId: z.string().describe('Paper docId.'),
      markdownContent: z.string().optional().describe('Full Markdown document to write. If omitted, Paper Pilot renders from stored annotations, Q&A, and summaryMarkdown.'),
      summaryMarkdown: z.string().optional().describe('Core summary section Markdown to store and render at the top of the note.'),
      targetDir: z.string().optional().describe('Optional override directory path inside Obsidian vault.'),
      fileName: z.string().optional().describe('Optional override filename (e.g. "2025 - Attention Is All You Need.md").'),
      overwrite: z.boolean().optional().describe('Replace the exact target file, including any existing user notes. Defaults to false.'),
    },
  },
  async (args) => {
    try {
      const res = writeObsidianNote(args);
      return okResult(
        `Saved Obsidian reading note to ${res.outputPath} (${res.bytesWritten} bytes).`,
        { ok: true, ...res },
      );
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

// 5. App-only tools (hidden from model, called by the Paper Pilot UI iframe via app.callServerTool)
const APP_ONLY_META = { ui: { visibility: ['app' as const] } };

registerAppTool(
  server,
  'app_bootstrap',
  {
    description: 'Load Paper Pilot UI bootstrap state.',
    inputSchema: {
      docId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const settings = getPublicSettings();
    const translatorStatus = await getTranslatorStatus();
    const recent = listRecentPapers(20);
    const detectedVaults = detectObsidianVaults();
    const record = args.docId ? loadPaperRecord(args.docId) : null;
    return okResult('bootstrap ok', {
      ok: true,
      settings,
      translatorStatus,
      recent,
      detectedVaults,
      record,
      obsidianNoteExists: Boolean(record?.lastObsidianPath && fs.existsSync(record.lastObsidianPath)),
    });
  },
);

registerAppTool(
  server,
  'app_zotero_list',
  {
    description: 'Query local Zotero collections and PDF papers.',
    inputSchema: {
      collectionId: z.number().int().optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(300).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const res = await queryZoteroLibrary(args);
    return okResult(`zotero papers: ${res.papers.length}`, { ok: true, ...res });
  },
);

registerAppTool(
  server,
  'app_local_browse',
  {
    description: 'Browse a local directory or recursively search PDFs inside a folder.',
    inputSchema: {
      dirPath: z.string().optional(),
      searchQuery: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      if (args.searchQuery && args.searchQuery.trim() && args.dirPath) {
        const hits = searchLocalPdfs(args.dirPath, args.searchQuery.trim(), 100);
        return okResult(`search hits: ${hits.length}`, {
          ok: true,
          mode: 'search',
          currentDir: args.dirPath,
          parentDir: null,
          entries: hits,
        });
      }
      const res = browseLocalDirectory(args.dirPath);
      return okResult(`entries: ${res.entries.length}`, { ok: true, mode: 'browse', ...res });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_browse_templates',
  {
    description: 'Browse local directories for PPT templates (.pptx/.potx files or ppt-master template workspace directories) or inspect a specific path.',
    inputSchema: {
      dirPath: z.string().optional(),
      inspectPath: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      if (args.inspectPath && args.inspectPath.trim()) {
        const inspected = inspectTemplatePath(args.inspectPath);
        return okResult(inspected.resolvedPath || 'inspected', { ok: true, mode: 'inspect', inspected });
      }
      const res = browseTemplateDirectory(args.dirPath);
      return okResult(`template entries: ${res.entries.length}`, { ok: true, mode: 'browse', ...res });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_open_paper',
  {
    description: 'Open a Zotero or local PDF file and return its persistent reading record.',
    inputSchema: {
      pdfPath: z.string(),
      docId: z.string().optional(),
      source: z.enum(['zotero', 'local', 'file_view']).optional(),
      title: z.string().optional(),
      authors: z.array(z.string()).optional(),
      year: z.string().optional(),
      venue: z.string().optional(),
      doi: z.string().optional(),
      abstractText: z.string().optional(),
      zoteroKey: z.string().optional(),
      zoteroItemId: z.number().int().optional(),
      collectionNames: z.array(z.string()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const record = openLocalPdf(args.pdfPath, {
        docId: args.docId,
        source: args.source,
        title: args.title,
        authors: args.authors,
        year: args.year,
        venue: args.venue,
        doi: args.doi,
        abstractText: args.abstractText,
        zoteroKey: args.zoteroKey,
        zoteroItemId: args.zoteroItemId,
        collectionNames: args.collectionNames,
      });
      warmTranslatorConnections();
      return okResult(`opened ${record.meta.docId}`, {
        ok: true,
        record,
        obsidianNoteExists: Boolean(record.lastObsidianPath && fs.existsSync(record.lastObsidianPath)),
        recent: listRecentPapers(20),
      });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_register_file_view',
  {
    description: 'Register an antigravity-file:// PDF view so annotations and Q&A persist locally.',
    inputSchema: {
      fileName: z.string(),
      contentKey: z.string(),
      sizeBytes: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const docId = computeDocId(`file_view:${args.fileName}:${args.contentKey}`);
    const record = upsertPaperMeta({
      docId,
      source: 'file_view',
      title: args.fileName.replace(/\.pdf$/i, '').replace(/[_+]+/g, ' '),
      authors: [],
      year: '',
      venue: '',
      doi: '',
      abstractText: '',
      pdfPath: '',
      fileName: args.fileName,
      sizeBytes: args.sizeBytes,
      lastOpenedAt: new Date().toISOString(),
    });
    return okResult(`registered ${docId}`, { ok: true, record });
  },
);

registerAppTool(
  server,
  'app_read_pdf_chunk',
  {
    description: 'Read a binary chunk of an open PDF as base64.',
    inputSchema: {
      docId: z.string(),
      offset: z.number().int().min(0),
      length: z.number().int().min(1).max(524288),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const chunk = readPdfChunkByDocId(args.docId, args.offset, args.length);
      return okResult(`chunk ${chunk.offset}+${chunk.bytesRead}/${chunk.totalBytes}`, { ok: true, ...chunk });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_update_last_page',
  {
    description: 'Persist current reading page number.',
    inputSchema: {
      docId: z.string(),
      page: z.number().int().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const record = loadPaperRecord(args.docId);
    if (!record) return errResult('Paper record not found');
    record.lastPage = args.page;
    savePaperRecord(record);
    return okResult('page saved', { ok: true, lastPage: args.page });
  },
);

registerAppTool(
  server,
  'app_translate',
  {
    description: 'Translate selected PDF text using configured backend (AGY Flash, DeepSeek, Gemini, Ollama, OpenAI-compatible, or Free Quick Translate).',
    inputSchema: {
      text: z.string(),
      contextSnippet: z.string().optional(),
      mathHint: z.string().optional(),
      providerOverride: z
        .enum(['agy_flash', 'deepseek', 'gemini_api', 'openai_compatible', 'ollama', 'free_google'])
        .optional(),
      agyModelOverride: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const res = await translateText(args);
    return okResult(res.ok ? res.translation : res.error || 'translate error', { ...res });
  },
);

const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

registerAppTool(
  server,
  'app_add_annotation',
  {
    description: 'Create a persistent highlight/annotation on a paper.',
    inputSchema: {
      docId: z.string(),
      page: z.number().int().min(1),
      color: z.enum(['yellow', 'blue', 'green', 'rose']).optional(),
      selectedText: z.string(),
      translation: z.string().optional(),
      note: z.string().optional(),
      contextSnippet: z.string().optional(),
      rects: z.array(rectSchema).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const item = addAnnotation(args.docId, args);
      return okResult(`annotation ${item.id} added`, { ok: true, item });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_update_annotation',
  {
    description: 'Update color, translation, or personal comment on an annotation.',
    inputSchema: {
      docId: z.string(),
      annotationId: z.string(),
      color: z.enum(['yellow', 'blue', 'green', 'rose']).optional(),
      translation: z.string().optional(),
      note: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const item = updateAnnotation(args.docId, args.annotationId, args);
      return okResult(`annotation ${item.id} updated`, { ok: true, item });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_delete_annotation',
  {
    description: 'Delete an annotation from a paper.',
    inputSchema: {
      docId: z.string(),
      annotationId: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const deleted = deleteAnnotation(args.docId, args.annotationId);
    return okResult(`deleted=${deleted}`, { ok: true, deleted });
  },
);

registerAppTool(
  server,
  'app_add_qa',
  {
    description: 'Log a reading Q&A question (selection, formula snip, or general paper question) asked to the Agent during reading.',
    inputSchema: {
      docId: z.string(),
      page: z.number().int().min(1),
      kind: z.enum(['selection', 'snip', 'general']).optional(),
      scope: z.enum(['paper', 'page']).optional(),
      selectedText: z.string().optional().default(''),
      contextSnippet: z.string().optional(),
      question: z.string(),
      answer: z.string().optional(),
      snipPath: z.string().optional(),
      meaningful: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const item = addQaItem(args.docId, args);
      return okResult(`qa ${item.id} added`, { ok: true, item });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_update_qa',
  {
    description: 'Update Q&A meaningful flag, question, or answer.',
    inputSchema: {
      docId: z.string(),
      qaId: z.string(),
      question: z.string().optional(),
      answer: z.string().optional(),
      meaningful: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const item = updateQaItem(args.docId, args.qaId, args);
      return okResult(`qa ${item.id} updated`, { ok: true, item });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_delete_qa',
  {
    description: 'Delete a Q&A log item.',
    inputSchema: {
      docId: z.string(),
      qaId: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const deleted = deleteQaItem(args.docId, args.qaId);
    return okResult(`deleted=${deleted}`, { ok: true, deleted });
  },
);

registerAppTool(
  server,
  'app_refresh_paper',
  {
    description: 'Reload latest PaperRecord from disk (picks up Q&A answers or Obsidian paths synced by the Agent).',
    inputSchema: {
      docId: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const record = loadPaperRecord(args.docId);
    if (!record) return errResult('Paper record not found');
    return okResult('refreshed', {
      ok: true,
      record,
      obsidianNoteExists: Boolean(record.lastObsidianPath && fs.existsSync(record.lastObsidianPath)),
    });
  },
);

registerAppTool(
  server,
  'app_save_snip',
  {
    description: 'Save a cropped formula/figure region PNG from the PDF canvas and return its absolute path.',
    inputSchema: {
      docId: z.string(),
      page: z.number().int().min(1),
      dataUrl: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const snipPath = saveSnipPng(args.docId, args.page, args.dataUrl);
      return okResult(snipPath, { ok: true, snipPath });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_export_obsidian_raw',
  {
    description: 'Directly render and save raw bilingual highlights + Q&A Markdown to Obsidian without waiting for an LLM synthesis turn.',
    inputSchema: {
      docId: z.string(),
      targetDir: z.string().optional(),
      fileName: z.string().optional(),
      overwrite: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const written = writeObsidianNote(args);
      return okResult(`Exported to ${written.outputPath}`, { ok: true, ...written });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

registerAppTool(
  server,
  'app_save_settings',
  {
    description: 'Save Paper Pilot settings (translator backend, API key, Zotero path, Obsidian vault, pinned folders).',
    inputSchema: {
      translator: z
        .object({
          provider: z
            .enum(['agy_flash', 'deepseek', 'gemini_api', 'openai_compatible', 'ollama', 'free_google'])
            .optional(),
          agyModel: z.string().optional(),
          apiBaseUrl: z.string().optional(),
          apiKey: z.string().optional(),
          model: z.string().optional(),
          targetLang: z.string().optional(),
          domainHint: z.string().optional(),
          autoTranslateOnSelect: z.boolean().optional(),
        })
        .optional(),
      zotero: z
        .object({
          dataDir: z.string().optional(),
          linkedAttachmentBaseDir: z.string().optional(),
        })
        .optional(),
      obsidian: z
        .object({
          vaultDir: z.string().optional(),
          notesSubdir: z.string().optional(),
        })
        .optional(),
      presentation: z
        .object({
          skillMode: z.enum(['auto', 'ppt-master', 'custom']).optional(),
          customSkillName: z.string().optional(),
          defaultMode: z.enum(['default', 'quick']).optional(),
          defaultScenario: z.enum(['group_meeting', 'quick_share', 'deep_dive']).optional(),
          defaultSlideRange: z.string().optional(),
          defaultLanguage: z.string().optional(),
          defaultPptxStrategy: z.enum(['fill_native', 'style_reference']).optional(),
          templates: z
            .array(
              z.object({
                id: z.string(),
                name: z.string(),
                path: z.string(),
                kind: z.enum(['pptx', 'workspace']),
              }),
            )
            .optional(),
          defaultTemplateId: z.string().optional(),
          templateWorkspace: z.string().optional(),
        })
        .optional(),
      localFolders: z.array(z.string()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const current = getPublicSettings();
      // Preserve existing API key if UI sends undefined (empty string explicitly clears)
      const patch: Record<string, unknown> = {};
      if (args.translator) {
        const tPatch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args.translator)) {
          if (v !== undefined) tPatch[k] = v;
        }
        patch.translator = tPatch;
      }
      if (args.zotero) {
        patch.zotero = {
          dataDir: args.zotero.dataDir ?? current.zotero.dataDir,
          linkedAttachmentBaseDir:
            args.zotero.linkedAttachmentBaseDir ?? current.zotero.linkedAttachmentBaseDir,
        };
      }
      if (args.obsidian) {
        patch.obsidian = {
          vaultDir: args.obsidian.vaultDir ?? current.obsidian.vaultDir,
          notesSubdir: args.obsidian.notesSubdir ?? current.obsidian.notesSubdir,
        };
      }
      if (args.presentation) {
        const pPatch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args.presentation)) {
          if (v !== undefined) pPatch[k] = v;
        }
        patch.presentation = pPatch;
      }
      if (args.localFolders !== undefined) {
        patch.localFolders = args.localFolders;
      }
      saveSettings(patch);
      const pub = getPublicSettings();
      const translatorStatus = await getTranslatorStatus();
      return okResult('settings saved', { ok: true, settings: pub, translatorStatus });
    } catch (err) {
      return errResult(err instanceof Error ? err.message : String(err));
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[paper-pilot] fatal server error:', err);
  process.exit(1);
});
