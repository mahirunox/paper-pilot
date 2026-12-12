import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AnnotationItem,
  HighlightColor,
  HighlightRect,
  PaperMeta,
  PaperRecord,
  PluginSettings,
  PresentationSettings,
  PresentationTemplatePreset,
  QaItem,
  QaKind,
  QaScope,
} from './types.js';

function resolveDataDir(): string {
  const fromEnv =
    process.env.PAPER_PILOT_DATA_DIR || process.env.PAPER_LENS_DATA_DIR || process.env.PLUGIN_DATA;
  if (fromEnv && fromEnv.trim()) {
    return path.resolve(fromEnv.trim());
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'paper-pilot');
}

export const DATA_DIR = resolveDataDir();
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const PAPERS_DIR = path.join(DATA_DIR, 'papers');
const SNIPS_DIR = path.join(DATA_DIR, 'snips');
const RECENT_PATH = path.join(DATA_DIR, 'recent.json');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');

function ensureDirs(): void {
  for (const dir of [DATA_DIR, PAPERS_DIR, SNIPS_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  ensureDirs();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tmpPath, filePath);
  if (mode !== undefined) {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
  }
}

function detectDefaultZoteroDir(): string {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Zotero'),
    path.join(home, 'Documents', 'Zotero'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'zotero.sqlite'))) {
      return dir;
    }
  }
  return path.join(home, 'Zotero');
}

const VAULT_CACHE_TTL_MS = 5 * 60_000;
let cachedVaults: { list: string[]; expiresAt: number } | null = null;
let cachedSettings: { stamp: string; value: PluginSettings } | null = null;
let cachedRecent: { stamp: string; value: PaperMeta[] } | null = null;

export function detectObsidianVaults(forceRefresh = false): string[] {
  const now = Date.now();
  if (!forceRefresh && cachedVaults && now < cachedVaults.expiresAt) {
    return cachedVaults.list;
  }
  const home = os.homedir();
  const docs = path.join(home, 'Documents');
  const vaults: string[] = [];
  const checkDir = (dir: string, depth: number): void => {
    if (depth > 2 || !fs.existsSync(dir)) return;
    try {
      if (fs.existsSync(path.join(dir, '.obsidian'))) {
        vaults.push(dir);
        return;
      }
      if (depth === 2) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (entry.name === 'node_modules') continue;
        checkDir(path.join(dir, entry.name), depth + 1);
      }
    } catch {
      // Ignore permission errors
    }
  };
  checkDir(docs, 0);
  const oneDriveDocs = path.join(home, 'OneDrive', 'Documents');
  if (fs.existsSync(oneDriveDocs)) {
    checkDir(oneDriveDocs, 0);
  }
  checkDir(home, 1);
  const result = [...new Set(vaults)];
  cachedVaults = { list: result, expiresAt: now + VAULT_CACHE_TTL_MS };
  return result;
}

function defaultSettings(includeVaultScan = true): PluginSettings {
  const detectedVaults = includeVaultScan ? detectObsidianVaults() : [];
  const docsDir = path.join(os.homedir(), 'Documents');
  const localFolders: string[] = [];
  if (fs.existsSync(docsDir)) {
    localFolders.push(docsDir);
  }
  for (const v of detectedVaults.slice(0, 2)) {
    if (!localFolders.includes(v)) localFolders.push(v);
  }
  return {
    translator: {
      provider: 'free_google',
      agyModel: 'flash_lite',
      apiBaseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      targetLang: '中文',
      domainHint: '科研学术论文（保留公式符号与关键专业术语）',
      autoTranslateOnSelect: false,
    },
    zotero: {
      dataDir: detectDefaultZoteroDir(),
      linkedAttachmentBaseDir: '',
    },
    obsidian: {
      vaultDir: detectedVaults[0] || '',
      notesSubdir: 'Paper Notes',
    },
    presentation: {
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
    },
    localFolders,
  };
}

function normalizePresentationSettings(
  base: PresentationSettings,
  override?: Partial<PresentationSettings>,
): PresentationSettings {
  const merged: PresentationSettings = {
    ...base,
    ...(override || {}),
  };
  const rawTemplates = Array.isArray(override?.templates)
    ? override.templates
    : Array.isArray(base.templates)
      ? base.templates
      : [];
  const seenIds = new Set<string>();
  const templates: PresentationTemplatePreset[] = [];
  for (const item of rawTemplates) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
    if (!rawPath) continue;
    const kind =
      item.kind === 'pptx' || item.kind === 'workspace'
        ? item.kind
        : /\.(pptx|potx)$/i.test(rawPath)
          ? 'pptx'
          : 'workspace';
    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `tpl_${computeDocId(rawPath).slice(0, 8)}`;
    const id = seenIds.has(rawId) ? `${rawId}_${templates.length + 1}` : rawId;
    seenIds.add(id);
    const fallbackName = path.basename(rawPath).replace(/\.(pptx|potx)$/i, '') || rawPath;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : fallbackName;
    templates.push({ id, name, path: rawPath, kind });
  }

  let defaultTemplateId = typeof merged.defaultTemplateId === 'string' ? merged.defaultTemplateId.trim() : '';
  const legacyWorkspace = typeof merged.templateWorkspace === 'string' ? merged.templateWorkspace.trim() : '';

  // Smoothly migrate legacy single templateWorkspace into the templates preset list when no templates were saved yet
  if (templates.length === 0 && legacyWorkspace && override?.templates === undefined) {
    const legacyId = 'tpl_legacy_workspace';
    templates.push({
      id: legacyId,
      name: path.basename(legacyWorkspace) || '默认模板工作区',
      path: legacyWorkspace,
      kind: /\.(pptx|potx)$/i.test(legacyWorkspace) ? 'pptx' : 'workspace',
    });
    defaultTemplateId = legacyId;
  }

  if (defaultTemplateId && !templates.some((t) => t.id === defaultTemplateId)) {
    defaultTemplateId = '';
  }

  const activeDefault = templates.find((t) => t.id === defaultTemplateId);
  const templateWorkspace =
    activeDefault?.kind === 'workspace'
      ? activeDefault.path
      : override?.templates !== undefined
        ? ''
        : legacyWorkspace;

  return {
    skillMode: merged.skillMode || 'auto',
    customSkillName: (merged.customSkillName || '').trim(),
    defaultMode: merged.defaultMode === 'quick' ? 'quick' : 'default',
    defaultScenario:
      merged.defaultScenario === 'quick_share' || merged.defaultScenario === 'deep_dive'
        ? merged.defaultScenario
        : 'group_meeting',
    defaultSlideRange: (merged.defaultSlideRange || '10-14').trim() || '10-14',
    defaultLanguage: (merged.defaultLanguage || '中文（保留关键英文术语）').trim() || '中文（保留关键英文术语）',
    defaultPptxStrategy: merged.defaultPptxStrategy === 'style_reference' ? 'style_reference' : 'fill_native',
    templates,
    defaultTemplateId,
    templateWorkspace,
  };
}

export function loadSettings(): PluginSettings {
  ensureDirs();
  if (!fs.existsSync(SETTINGS_PATH)) {
    if (cachedSettings?.stamp === 'missing') {
      return cachedSettings.value;
    }
    const defaults = defaultSettings(true);
    cachedSettings = { stamp: 'missing', value: defaults };
    return defaults;
  }
  try {
    const stat = fs.statSync(SETTINGS_PATH);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (cachedSettings && cachedSettings.stamp === stamp) {
      return cachedSettings.value;
    }
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) as Partial<PluginSettings>;
    const needsVaultScan =
      !raw.obsidian?.vaultDir || !Array.isArray(raw.localFolders) || raw.localFolders.length === 0;
    const defaults = defaultSettings(needsVaultScan);
    const merged: PluginSettings = {
      translator: { ...defaults.translator, ...(raw.translator || {}) },
      zotero: { ...defaults.zotero, ...(raw.zotero || {}) },
      obsidian: { ...defaults.obsidian, ...(raw.obsidian || {}) },
      presentation: normalizePresentationSettings(defaults.presentation, raw.presentation),
      localFolders:
        Array.isArray(raw.localFolders) && raw.localFolders.length > 0
          ? raw.localFolders
          : defaults.localFolders,
    };
    cachedSettings = { stamp, value: merged };
    return merged;
  } catch {
    return defaultSettings(true);
  }
}

export function saveSettings(patch: Partial<PluginSettings>): PluginSettings {
  const current = loadSettings();
  const next: PluginSettings = {
    translator: { ...current.translator, ...(patch.translator || {}) },
    zotero: { ...current.zotero, ...(patch.zotero || {}) },
    obsidian: { ...current.obsidian, ...(patch.obsidian || {}) },
    presentation: normalizePresentationSettings(current.presentation, patch.presentation),
    localFolders: patch.localFolders ?? current.localFolders,
  };
  writeJsonAtomic(SETTINGS_PATH, next, 0o600);
  cachedSettings = null;
  return next;
}

/** Return settings safe to expose to the model (strips API key). */
export function getPublicSettings(): Omit<PluginSettings, 'translator'> & {
  translator: Omit<PluginSettings['translator'], 'apiKey'> & { hasApiKey: boolean };
} {
  const s = loadSettings();
  const { apiKey, ...restTranslator } = s.translator;
  return {
    ...s,
    translator: {
      ...restTranslator,
      hasApiKey: Boolean(apiKey && apiKey.trim().length > 0),
    },
  };
}

export function computeDocId(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function paperRecordPath(docId: string): string {
  const safe = docId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(PAPERS_DIR, `${safe}.json`);
}

export function loadPaperRecord(docId: string): PaperRecord | null {
  ensureDirs();
  const p = paperRecordPath(docId);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as PaperRecord;
  } catch {
    return null;
  }
}

export function upsertPaperMeta(meta: PaperMeta): PaperRecord {
  const existing = loadPaperRecord(meta.docId);
  const now = new Date().toISOString();
  const record: PaperRecord = existing
    ? {
        ...existing,
        meta: {
          ...existing.meta,
          ...meta,
          lastOpenedAt: now,
        },
        updatedAt: now,
      }
    : {
        meta: { ...meta, lastOpenedAt: now },
        annotations: [],
        qa: [],
        summaryDraft: '',
        lastPage: 1,
        updatedAt: now,
      };
  writeJsonAtomic(paperRecordPath(meta.docId), record);
  updateRecentList(record.meta);
  return record;
}

export function savePaperRecord(record: PaperRecord): PaperRecord {
  record.updatedAt = new Date().toISOString();
  writeJsonAtomic(paperRecordPath(record.meta.docId), record);
  return record;
}

export function listRecentPapers(limit = 20): PaperMeta[] {
  ensureDirs();
  if (!fs.existsSync(RECENT_PATH)) return [];
  try {
    const stat = fs.statSync(RECENT_PATH);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (cachedRecent && cachedRecent.stamp === stamp) {
      return cachedRecent.value.slice(0, limit);
    }
    const items = JSON.parse(fs.readFileSync(RECENT_PATH, 'utf8')) as PaperMeta[];
    cachedRecent = { stamp, value: items };
    return items.slice(0, limit);
  } catch {
    return [];
  }
}

function updateRecentList(meta: PaperMeta): void {
  const list = listRecentPapers(40).filter((item) => item.docId !== meta.docId);
  list.unshift(meta);
  const trimmed = list.slice(0, 30);
  writeJsonAtomic(RECENT_PATH, trimmed);
  cachedRecent = null;
}

export function addAnnotation(
  docId: string,
  input: {
    page: number;
    color?: HighlightColor;
    selectedText: string;
    translation?: string;
    note?: string;
    contextSnippet?: string;
    rects?: HighlightRect[];
  },
): AnnotationItem {
  const record = loadPaperRecord(docId);
  if (!record) {
    throw new Error(`Paper record not found for docId=${docId}`);
  }
  const now = new Date().toISOString();
  const item: AnnotationItem = {
    id: `ann_${crypto.randomBytes(5).toString('hex')}`,
    page: Math.max(1, Math.floor(input.page)),
    color: input.color || 'yellow',
    selectedText: input.selectedText.trim(),
    translation: (input.translation || '').trim(),
    note: (input.note || '').trim(),
    contextSnippet: (input.contextSnippet || '').trim().slice(0, 1200),
    rects: Array.isArray(input.rects) ? input.rects : [],
    createdAt: now,
    updatedAt: now,
  };
  record.annotations.push(item);
  record.annotations.sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt));
  savePaperRecord(record);
  return item;
}

export function updateAnnotation(
  docId: string,
  annotationId: string,
  patch: Partial<Pick<AnnotationItem, 'color' | 'translation' | 'note' | 'selectedText'>>,
): AnnotationItem {
  const record = loadPaperRecord(docId);
  if (!record) throw new Error(`Paper record not found for docId=${docId}`);
  const target = record.annotations.find((a) => a.id === annotationId);
  if (!target) throw new Error(`Annotation not found: ${annotationId}`);
  if (patch.color !== undefined) target.color = patch.color;
  if (patch.translation !== undefined) target.translation = patch.translation.trim();
  if (patch.note !== undefined) target.note = patch.note.trim();
  if (patch.selectedText !== undefined) target.selectedText = patch.selectedText.trim();
  target.updatedAt = new Date().toISOString();
  savePaperRecord(record);
  return target;
}

export function deleteAnnotation(docId: string, annotationId: string): boolean {
  const record = loadPaperRecord(docId);
  if (!record) return false;
  const before = record.annotations.length;
  record.annotations = record.annotations.filter((a) => a.id !== annotationId);
  if (record.annotations.length !== before) {
    savePaperRecord(record);
    return true;
  }
  return false;
}

export function addQaItem(
  docId: string,
  input: {
    page: number;
    kind?: QaKind;
    scope?: QaScope;
    selectedText?: string;
    contextSnippet?: string;
    question: string;
    answer?: string;
    snipPath?: string;
    meaningful?: boolean;
  },
): QaItem {
  const record = loadPaperRecord(docId);
  if (!record) throw new Error(`Paper record not found for docId=${docId}`);
  const now = new Date().toISOString();
  const selectedText = (input.selectedText || '').trim();
  const inferredKind: QaKind =
    input.kind || (input.snipPath ? 'snip' : selectedText ? 'selection' : 'general');
  const scope: QaScope | undefined =
    inferredKind === 'general' ? input.scope || 'paper' : input.scope;
  const item: QaItem = {
    id: `qa_${crypto.randomBytes(5).toString('hex')}`,
    page: Math.max(1, Math.floor(input.page || 1)),
    kind: inferredKind,
    ...(scope ? { scope } : {}),
    selectedText,
    contextSnippet: (input.contextSnippet || '').trim().slice(0, 1200),
    question: input.question.trim(),
    answer: (input.answer || '').trim(),
    snipPath: input.snipPath,
    meaningful: input.meaningful ?? true,
    createdAt: now,
    updatedAt: now,
  };
  record.qa.push(item);
  savePaperRecord(record);
  return item;
}

export function updateQaItem(
  docId: string,
  qaId: string,
  patch: Partial<Pick<QaItem, 'question' | 'answer' | 'meaningful'>>,
): QaItem {
  const record = loadPaperRecord(docId);
  if (!record) throw new Error(`Paper record not found for docId=${docId}`);
  const target = record.qa.find((q) => q.id === qaId);
  if (!target) throw new Error(`Q&A item not found: ${qaId}`);
  if (patch.question !== undefined) target.question = patch.question.trim();
  if (patch.answer !== undefined) target.answer = patch.answer.trim();
  if (patch.meaningful !== undefined) target.meaningful = patch.meaningful;
  target.updatedAt = new Date().toISOString();
  savePaperRecord(record);
  return target;
}

export function deleteQaItem(docId: string, qaId: string): boolean {
  const record = loadPaperRecord(docId);
  if (!record) return false;
  const before = record.qa.length;
  record.qa = record.qa.filter((q) => q.id !== qaId);
  if (record.qa.length !== before) {
    savePaperRecord(record);
    return true;
  }
  return false;
}

export function saveSnipPng(docId: string, page: number, base64DataUrl: string): string {
  ensureDirs();
  const cleaned = base64DataUrl.replace(/^data:image\/\w+;base64,/, '');
  const buf = Buffer.from(cleaned, 'base64');
  const safeDoc = docId.replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `${safeDoc}-p${page}-${Date.now()}.png`;
  const filePath = path.join(SNIPS_DIR, fileName);
  fs.writeFileSync(filePath, buf);
  return filePath;
}
