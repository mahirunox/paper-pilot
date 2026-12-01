import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Copy,
  Languages,
  MessageSquare,
  Paperclip,
  Send,
  Settings,
  X,
} from 'lucide-react';
import { MathText } from './MathText.js';
import type {
  HighlightColor,
  PublicSettings,
  SelectionDraft,
  TranslatorProvider,
  TranslatorStatus,
} from '../types.js';

interface SelectionPopoverProps {
  selection: SelectionDraft;
  settings: PublicSettings | null;
  translatorStatus: TranslatorStatus | null;
  hostLabel?: string;
  canMessage: boolean;
  canAttachContext: boolean;
  autoTranslate?: boolean;
  onTranslate: (
    text: string,
    contextSnippet: string,
    providerOverride?: TranslatorProvider,
    mathHint?: string,
  ) => Promise<{
    ok: boolean;
    translation: string;
    providerUsed: TranslatorProvider;
    modelUsed: string;
    cached?: boolean;
    latencyMs: number;
    fallbackToChat?: boolean;
    error?: string;
  }>;
  onTranslateInChat: (selection: SelectionDraft) => Promise<void>;
  onSaveHighlight: (color: HighlightColor, translation: string, note: string) => Promise<void>;
  onAskAgent: (question: string, selection: SelectionDraft) => Promise<void>;
  onAttachContext: (selection: SelectionDraft) => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}

const PROVIDER_LABELS: Record<TranslatorProvider, string> = {
  agy_flash: 'AGY Flash',
  deepseek: 'DeepSeek',
  gemini_api: 'Gemini API',
  ollama: 'Ollama',
  openai_compatible: '自定义 API',
  free_google: '免费快译',
};

const QUICK_QUESTIONS = [
  '通俗解释这段在讲什么',
  '推导这里的数学/公式细节',
  '这段与全文核心贡献的关系',
  '这里隐含了哪些前提或局限？',
];

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  selection,
  settings,
  translatorStatus,
  hostLabel = 'Agent',
  canMessage,
  canAttachContext,
  autoTranslate = false,
  onTranslate,
  onTranslateInChat,
  onSaveHighlight,
  onAskAgent,
  onAttachContext,
  onOpenSettings,
  onClose,
}) => {
  const configuredProvider: TranslatorProvider = settings?.translator.provider || 'free_google';
  const resolvedDefaultProvider: TranslatorProvider =
    configuredProvider === 'agy_flash' && translatorStatus && !translatorStatus.agyFlashAvailable
      ? 'free_google'
      : configuredProvider;
  const [mode, setMode] = useState<'idle' | 'translate' | 'ask' | 'annotate'>('idle');
  const [provider, setProvider] = useState<TranslatorProvider>(resolvedDefaultProvider);

  useEffect(() => {
    setProvider(resolvedDefaultProvider);
  }, [resolvedDefaultProvider]);

  const translateSeqRef = useRef(0);

  // Translation state
  const [translating, setTranslating] = useState(false);
  const [translation, setTranslation] = useState('');
  const [transMeta, setTransMeta] = useState('');
  const [transError, setTransError] = useState('');
  const [fallbackToChat, setFallbackToChat] = useState(false);

  // Ask Agent state
  const [question, setQuestion] = useState('');
  const [sendingAsk, setSendingAsk] = useState(false);

  // Annotate note state
  const [hlColor, setHlColor] = useState<HighlightColor>('yellow');
  const [noteText, setNoteText] = useState('');
  const [savingHl, setSavingHl] = useState(false);

  // Clamp floating popover inside viewport
  const left = Math.max(12, Math.min(selection.anchorX - 180, window.innerWidth - 404));
  const preferTop = selection.anchorY + 14;
  const top =
    preferTop + 260 > window.innerHeight
      ? Math.max(52, selection.anchorY - 260)
      : Math.max(52, preferTop);

  const runTranslate = async (overrideProvider?: TranslatorProvider) => {
    const seq = ++translateSeqRef.current;
    const activeProvider = overrideProvider || provider;
    setProvider(activeProvider);
    setMode('translate');
    setTranslating(true);
    setTransError('');
    setFallbackToChat(false);
    try {
      const res = await onTranslate(
        selection.text,
        selection.contextSnippet,
        activeProvider,
        selection.mathHint,
      );
      if (seq !== translateSeqRef.current) return;
      if (res.ok) {
        setTranslation(res.translation);
        const latLabel =
          res.latencyMs < 1000 ? `${res.latencyMs}ms` : `${(res.latencyMs / 1000).toFixed(2)}s`;
        setTransMeta(
          `${PROVIDER_LABELS[res.providerUsed] || res.providerUsed}${res.modelUsed ? ` · ${res.modelUsed}` : ''} · ${latLabel}${res.cached ? ' · 缓存' : ''}`,
        );
      } else {
        setTransError(res.error || '翻译失败');
        setFallbackToChat(Boolean(res.fallbackToChat));
      }
    } catch (err) {
      if (seq !== translateSeqRef.current) return;
      setTransError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === translateSeqRef.current) {
        setTranslating(false);
      }
    }
  };

  useEffect(() => {
    translateSeqRef.current++;
    setTranslation('');
    setTransMeta('');
    setTransError('');
    setFallbackToChat(false);
    setQuestion('');
    setNoteText('');
    if (autoTranslate) {
      void runTranslate(resolvedDefaultProvider);
    } else {
      setMode('idle');
    }
  }, [selection.text, selection.page, autoTranslate]);

  const handleAskSubmit = async (q: string) => {
    const cleaned = q.trim();
    if (!cleaned) return;
    setSendingAsk(true);
    try {
      await onAskAgent(cleaned, selection);
      onClose();
    } finally {
      setSendingAsk(false);
    }
  };

  const handleSave = async (colorOverride?: HighlightColor) => {
    setSavingHl(true);
    try {
      await onSaveHighlight(colorOverride || hlColor, translation, noteText);
      onClose();
    } finally {
      setSavingHl(false);
    }
  };

  return (
    <div
      className="pl-popover"
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="pl-popover-bar">
        <button
          className={`pl-btn ${mode === 'translate' ? 'pl-btn-active' : 'pl-btn-outline'}`}
          onClick={() => runTranslate()}
        >
          <Languages size={13} /> 翻译
        </button>

        <button
          className={`pl-btn ${mode === 'ask' ? 'pl-btn-active' : 'pl-btn-primary'}`}
          disabled={!canMessage}
          title={canMessage ? '带着上下文直接向左侧 Agent 提问' : '仅在对话侧边栏中可用'}
          onClick={() => setMode(mode === 'ask' ? 'idle' : 'ask')}
        >
          <MessageSquare size={13} /> 问 Agent
        </button>

        {canAttachContext && (
          <button
            className="pl-btn pl-btn-outline"
            title="把选中片段挂到左侧对话框输入区，继续补充你的问题"
            onClick={async () => {
              await onAttachContext(selection);
              onClose();
            }}
          >
            <Paperclip size={13} /> 挂入
          </button>
        )}

        <div className="pl-divider-v" />

        {(['yellow', 'blue', 'green', 'rose'] as HighlightColor[]).map((c) => (
          <button
            key={c}
            className={`pl-hl-dot pl-hl-dot-${c}`}
            title={
              c === 'yellow'
                ? '黄色高亮（重点）'
                : c === 'blue'
                  ? '蓝色高亮（方法/推导）'
                  : c === 'green'
                    ? '绿色高亮（结论/实验）'
                    : '粉色高亮（疑问/局限）'
            }
            onClick={() => handleSave(c)}
          />
        ))}

        <button
          className="pl-btn pl-btn-icon"
          style={{ marginLeft: 'auto' }}
          title="关闭"
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>

      {mode === 'translate' && (
        <div className="pl-popover-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <select
              className="pl-select"
              style={{ width: 'auto', padding: '3px 7px', fontSize: 11.5 }}
              value={provider}
              onChange={(e) => runTranslate(e.target.value as TranslatorProvider)}
            >
              <option value="free_google">免费快译 (免 Key)</option>
              <option value="deepseek">DeepSeek API</option>
              <option value="gemini_api">Gemini API</option>
              <option value="ollama">Ollama 本地</option>
              <option value="openai_compatible">自定义 API</option>
              <option value="agy_flash">
                AGY 内置 Flash {translatorStatus?.agyFlashAvailable ? '' : '(需左侧对话)'}
              </option>
            </select>
            <button
              className="pl-btn"
              style={{ height: 24, fontSize: 11 }}
              onClick={onOpenSettings}
            >
              <Settings size={12} /> 配置
            </button>
          </div>

          {translating ? (
            <div className="pl-translation-box" style={{ color: 'var(--text-secondary)' }}>
              正在使用 {PROVIDER_LABELS[provider]} 翻译...
            </div>
          ) : transError ? (
            <div className="pl-error-banner">
              <div>{transError}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 7 }}>
                {fallbackToChat && canMessage && (
                  <button
                    className="pl-btn pl-btn-primary"
                    style={{ height: 25, fontSize: 11.5 }}
                    onClick={async () => {
                      await onTranslateInChat(selection);
                      onClose();
                    }}
                  >
                    <Languages size={12} /> 发给左侧 {hostLabel} 翻译（免 Key）
                  </button>
                )}
                {provider !== 'free_google' && (
                  <button
                    className="pl-btn pl-btn-outline"
                    style={{ height: 25, fontSize: 11.5 }}
                    onClick={() => runTranslate('free_google')}
                  >
                    临时改用免费快译
                  </button>
                )}
                <button
                  className="pl-btn pl-btn-outline"
                  style={{ height: 25, fontSize: 11.5 }}
                  onClick={onOpenSettings}
                >
                  配置 DeepSeek / API Key
                </button>
              </div>
            </div>
          ) : (
            <>
              <MathText text={translation} className="pl-translation-box" />
              {transMeta && (
                <div className="pl-translation-meta">
                  <span>{transMeta}</span>
                  <button
                    className="pl-btn"
                    style={{ height: 20, fontSize: 11 }}
                    onClick={() => navigator.clipboard?.writeText(translation)}
                  >
                    <Copy size={11} /> 复制
                  </button>
                </div>
              )}

              <input
                className="pl-input"
                placeholder="可选：顺手加一句你的批注（保存时连同中英对照一起归档）"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {(['yellow', 'blue', 'green', 'rose'] as HighlightColor[]).map((c) => (
                    <button
                      key={c}
                      className={`pl-hl-dot pl-hl-dot-${c}`}
                      style={
                        hlColor === c ? { outline: '2px solid var(--accent)', outlineOffset: 1 } : undefined
                      }
                      onClick={() => setHlColor(c)}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {canMessage && (
                    <button
                      className="pl-btn pl-btn-outline"
                      title={`把这段发给左侧 ${hostLabel} 模型做高精度学术翻译`}
                      onClick={async () => {
                        await onTranslateInChat(selection);
                        onClose();
                      }}
                    >
                      <Languages size={12} /> {hostLabel} 精译
                    </button>
                  )}
                  {canMessage && (
                    <button
                      className="pl-btn pl-btn-outline"
                      onClick={() => setMode('ask')}
                    >
                      <MessageSquare size={12} /> 追问
                    </button>
                  )}
                  <button
                    className="pl-btn pl-btn-primary"
                    disabled={savingHl}
                    onClick={() => handleSave(hlColor)}
                  >
                    <BookmarkPlus size={13} /> 存为中英批注
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {mode === 'ask' && (
        <div className="pl-popover-body">
          <div className="pl-chips">
            {QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                className="pl-chip"
                disabled={sendingAsk}
                onClick={() => handleAskSubmit(q)}
              >
                {q}
              </button>
            ))}
          </div>
          <form
            style={{ display: 'flex', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              handleAskSubmit(question);
            }}
          >
            <input
              className="pl-input"
              autoFocus
              placeholder="输入你想问 Agent 的问题（自动附带页码与原文语境）..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button
              type="submit"
              className="pl-btn pl-btn-primary"
              disabled={sendingAsk || !question.trim()}
            >
              <Send size={13} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
