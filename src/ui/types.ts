export type {
  AnnotationItem,
  HighlightColor,
  HighlightRect,
  LocalDirEntry,
  PaperMeta,
  PaperRecord,
  PaperSource,
  PresentationGenerateMode,
  PresentationPptxStrategy,
  PresentationScenario,
  PresentationSettings,
  PresentationSkillMode,
  PresentationTemplateKind,
  PresentationTemplatePreset,
  QaItem,
  QaKind,
  QaScope,
  TemplateDirEntry,
  TranslatorProvider,
  ZoteroCollection,
  ZoteroPaperSummary,
} from '../server/types.js';

import type { PresentationSettings } from '../server/types.js';

export interface PublicSettings {
  translator: {
    provider: 'agy_flash' | 'deepseek' | 'gemini_api' | 'openai_compatible' | 'ollama' | 'free_google';
    agyModel: string;
    apiBaseUrl: string;
    model: string;
    targetLang: string;
    domainHint: string;
    hasApiKey: boolean;
    autoTranslateOnSelect?: boolean;
  };
  zotero: {
    dataDir: string;
    linkedAttachmentBaseDir: string;
  };
  obsidian: {
    vaultDir: string;
    notesSubdir: string;
  };
  presentation: PresentationSettings;
  localFolders: string[];
}

export interface TranslatorStatus {
  agyFlashAvailable: boolean;
  agyFlashReason: string;
  agyDefaultModels: Array<{ id: string; label: string; note: string }>;
  apiPresets: Array<{
    provider: 'agy_flash' | 'deepseek' | 'gemini_api' | 'openai_compatible' | 'ollama' | 'free_google';
    label: string;
    baseUrl: string;
    defaultModel: string;
    requiresKey: boolean;
  }>;
}

export interface SelectionDraft {
  page: number;
  text: string;
  contextSnippet: string;
  mathHint?: string;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
  anchorX: number;
  anchorY: number;
}
