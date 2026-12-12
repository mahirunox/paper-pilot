export type PaperSource = 'zotero' | 'local' | 'file_view';

export type HighlightColor = 'yellow' | 'blue' | 'green' | 'rose';

export type QaKind = 'selection' | 'snip' | 'general';

export type QaScope = 'paper' | 'page';

export type PresentationSkillMode = 'auto' | 'ppt-master' | 'custom';

export type PresentationGenerateMode = 'default' | 'quick';

export type PresentationScenario = 'group_meeting' | 'quick_share' | 'deep_dive';

export type PresentationTemplateKind = 'pptx' | 'workspace';

export type PresentationPptxStrategy = 'fill_native' | 'style_reference';

export interface PresentationTemplatePreset {
  id: string;
  name: string;
  path: string;
  kind: PresentationTemplateKind;
}

export type TranslatorProvider =
  | 'agy_flash'
  | 'deepseek'
  | 'gemini_api'
  | 'openai_compatible'
  | 'ollama'
  | 'free_google';

export interface HighlightRect {
  /** Normalized 0..1 coordinates relative to page viewport width/height */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaperMeta {
  docId: string;
  source: PaperSource;
  title: string;
  authors: string[];
  year: string;
  venue: string;
  doi: string;
  abstractText: string;
  zoteroKey?: string;
  zoteroItemId?: number;
  collectionNames?: string[];
  pdfPath: string;
  fileName: string;
  sizeBytes: number;
  lastOpenedAt: string;
}

export interface AnnotationItem {
  id: string;
  page: number;
  color: HighlightColor;
  selectedText: string;
  translation: string;
  note: string;
  contextSnippet: string;
  rects: HighlightRect[];
  createdAt: string;
  updatedAt: string;
}

export interface QaItem {
  id: string;
  page: number;
  kind?: QaKind;
  scope?: QaScope;
  selectedText: string;
  contextSnippet: string;
  question: string;
  answer: string;
  snipPath?: string;
  meaningful: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaperRecord {
  meta: PaperMeta;
  annotations: AnnotationItem[];
  qa: QaItem[];
  summaryDraft: string;
  lastPage: number;
  lastObsidianPath?: string;
  updatedAt: string;
}

export interface TranslatorSettings {
  provider: TranslatorProvider;
  /** AGY built-in model alias or explicit model ID (e.g. flash_lite, flash, gemini-4-hydrogen-low) */
  agyModel: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  targetLang: string;
  domainHint: string;
  /** Whether selecting text automatically runs translation (default false to avoid unintended API token usage) */
  autoTranslateOnSelect: boolean;
}

export interface ZoteroSettings {
  dataDir: string;
  linkedAttachmentBaseDir: string;
}

export interface ObsidianSettings {
  vaultDir: string;
  notesSubdir: string;
}

export interface PresentationSettings {
  skillMode: PresentationSkillMode;
  customSkillName: string;
  defaultMode: PresentationGenerateMode;
  defaultScenario: PresentationScenario;
  defaultSlideRange: string;
  defaultLanguage: string;
  defaultPptxStrategy: PresentationPptxStrategy;
  templates: PresentationTemplatePreset[];
  defaultTemplateId: string;
  templateWorkspace: string;
}

export interface PluginSettings {
  translator: TranslatorSettings;
  zotero: ZoteroSettings;
  obsidian: ObsidianSettings;
  presentation: PresentationSettings;
  localFolders: string[];
}

export interface ZoteroCollection {
  id: number;
  name: string;
  parentId: number | null;
  paperCount: number;
}

export interface ZoteroPaperSummary {
  docId: string;
  attachmentItemId: number;
  parentItemId: number | null;
  attachmentKey: string;
  parentKey: string;
  title: string;
  authors: string[];
  year: string;
  venue: string;
  doi: string;
  abstractText: string;
  collectionIds: number[];
  collectionNames: string[];
  pdfPath: string;
  fileName: string;
  exists: boolean;
  sizeBytes: number;
  dateAdded: string;
}

export interface LocalDirEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export interface TemplateDirEntry extends LocalDirEntry {
  isTemplateWorkspace?: boolean;
}
