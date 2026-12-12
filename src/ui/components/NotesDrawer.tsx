import React, { useState } from 'react';
import {
  Check,
  ExternalLink,
  FileDown,
  Languages,
  MessageSquarePlus,
  Presentation,
  RefreshCw,
  Send,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { MathText } from './MathText.js';
import { baseName } from '../pathUtils.js';
import type { AnnotationItem, PaperRecord, QaItem, QaScope } from '../types.js';

interface NotesDrawerProps {
  record: PaperRecord;
  currentPage: number;
  hostLabel: string;
  canMessage: boolean;
  obsidianConfigured: boolean;
  obsidianNoteExists: boolean;
  onClose: () => void;
  onJumpToPage: (page: number) => void;
  onUpdateAnnotation: (
    id: string,
    patch: { translation?: string; note?: string; color?: AnnotationItem['color'] },
  ) => Promise<void>;
  onDeleteAnnotation: (id: string) => Promise<void>;
  onTranslateAnnotation: (ann: AnnotationItem) => Promise<void>;
  onAskGeneral: (question: string, scope: QaScope) => Promise<boolean>;
  onToggleQaMeaningful: (qa: QaItem) => Promise<void>;
  onDeleteQa: (id: string) => Promise<void>;
  onRefreshRecord: () => Promise<void>;
  onOpenQaTab: () => void;
  onSynthesizeObsidian: () => Promise<void>;
  onOpenPresentationModal: () => void;
  onExportRawObsidian: () => Promise<void>;
  onOpenObsidianFile: (filePath: string) => void;
  onOpenSettings: () => void;
}

const COLOR_NAMES: Record<AnnotationItem['color'], string> = {
  yellow: '重点',
  blue: '方法/推导',
  green: '结论/实验',
  rose: '疑问/局限',
};

export const NotesDrawer: React.FC<NotesDrawerProps> = ({
  record,
  currentPage,
  hostLabel,
  canMessage,
  obsidianConfigured,
  obsidianNoteExists,
  onClose,
  onJumpToPage,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onTranslateAnnotation,
  onAskGeneral,
  onToggleQaMeaningful,
  onDeleteQa,
  onRefreshRecord,
  onOpenQaTab,
  onSynthesizeObsidian,
  onOpenPresentationModal,
  onExportRawObsidian,
  onOpenObsidianFile,
  onOpenSettings,
}) => {
  const [subtab, setSubtab] = useState<'highlights' | 'qa'>('highlights');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [draftZh, setDraftZh] = useState('');
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [busyExport, setBusyExport] = useState(false);
  const [inlineAskText, setInlineAskText] = useState('');
  const [inlineAskScope, setInlineAskScope] = useState<QaScope>('paper');
  const [sendingInlineAsk, setSendingInlineAsk] = useState(false);

  const meaningfulQaCount = record.qa.filter((q) => q.meaningful).length;

  const submitInlineAsk = async () => {
    const trimmed = inlineAskText.trim();
    if (!trimmed || !canMessage || sendingInlineAsk) return;
    setSendingInlineAsk(true);
    try {
      const sent = await onAskGeneral(trimmed, inlineAskScope);
      if (sent) {
        setInlineAskText('');
      }
    } finally {
      setSendingInlineAsk(false);
    }
  };

  const startEdit = (ann: AnnotationItem) => {
    setEditingId(ann.id);
    setDraftNote(ann.note || '');
    setDraftZh(ann.translation || '');
  };

  const commitEdit = async (annId: string) => {
    await onUpdateAnnotation(annId, { note: draftNote, translation: draftZh });
    setEditingId(null);
  };

  return (
    <>
      <div className="pl-drawer-backdrop" onClick={onClose} />
      <aside className="pl-drawer pl-drawer-right">
        <div className="pl-drawer-head">
          <div className="pl-drawer-title">
            阅读笔记 · {record.annotations.length} 批注 / {meaningfulQaCount} 问答
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="pl-btn pl-btn-icon"
              title="刷新（拉取 Agent 同步回来的问答解答）"
              onClick={onRefreshRecord}
            >
              <RefreshCw size={14} />
            </button>
            <button className="pl-btn pl-btn-icon" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div style={{ padding: '8px 12px 0' }}>
          <div className="pl-tabs">
            <button
              className={`pl-tab ${subtab === 'highlights' ? 'pl-tab-active' : ''}`}
              onClick={() => setSubtab('highlights')}
            >
              高亮与中英对照 ({record.annotations.length})
            </button>
            <button
              className={`pl-tab ${subtab === 'qa' ? 'pl-tab-active' : ''}`}
              onClick={() => {
                if (subtab === 'qa') return;
                setSubtab('qa');
                onOpenQaTab();
              }}
            >
              阅读问答 ({record.qa.length})
            </button>
          </div>
        </div>

        <div className="pl-drawer-body">
          {subtab === 'highlights' && (
            <>
              {record.annotations.length === 0 ? (
                <div className="pl-empty">
                  在 PDF 中划选文本，点击颜色圆点或「翻译 → 存为中英批注」，就会归档到这里。
                </div>
              ) : (
                record.annotations.map((ann) => {
                  const isEditing = editingId === ann.id;
                  return (
                    <div key={ann.id} className={`pl-note-card pl-note-card-${ann.color}`}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <button
                          className="pl-chip"
                          onClick={() => {
                            onJumpToPage(ann.page);
                            onClose();
                          }}
                        >
                          p.{ann.page} · {COLOR_NAMES[ann.color]}
                        </button>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {!ann.translation && (
                            <button
                              className="pl-btn"
                              style={{ height: 22, fontSize: 11 }}
                              disabled={translatingId === ann.id}
                              onClick={async () => {
                                setTranslatingId(ann.id);
                                try {
                                  await onTranslateAnnotation(ann);
                                } finally {
                                  setTranslatingId(null);
                                }
                              }}
                            >
                              <Languages size={12} /> {translatingId === ann.id ? '翻译中...' : '补译'}
                            </button>
                          )}
                          <button
                            className="pl-btn"
                            style={{ height: 22, fontSize: 11 }}
                            onClick={() => (isEditing ? commitEdit(ann.id) : startEdit(ann))}
                          >
                            {isEditing ? (
                              <>
                                <Check size={12} /> 保存
                              </>
                            ) : (
                              '编辑'
                            )}
                          </button>
                          <button
                            className="pl-btn pl-btn-icon"
                            style={{ height: 22, width: 22 }}
                            title="删除批注"
                            onClick={() => onDeleteAnnotation(ann.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      <div className="pl-note-quote">{ann.selectedText}</div>

                      {isEditing ? (
                        <>
                          <textarea
                            className="pl-textarea"
                            placeholder="中文对照译文..."
                            value={draftZh}
                            onChange={(e) => setDraftZh(e.target.value)}
                          />
                          <textarea
                            className="pl-textarea"
                            placeholder="写下你的批注或想法..."
                            value={draftNote}
                            onChange={(e) => setDraftNote(e.target.value)}
                          />
                        </>
                      ) : (
                        <>
                          {ann.translation && <MathText text={ann.translation} className="pl-note-zh" />}
                          {ann.note && <div className="pl-note-comment">批注：{ann.note}</div>}
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}

          {subtab === 'qa' && (
            <>
              <div className="pl-qa-inline-composer">
                <div className="pl-qa-inline-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                    <MessageSquarePlus size={13} /> 自由提问（无需划词）
                  </span>
                  <div className="pl-tabs" style={{ padding: 2 }}>
                    <button
                      type="button"
                      className={`pl-tab ${inlineAskScope === 'paper' ? 'pl-tab-active' : ''}`}
                      style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                      disabled={sendingInlineAsk}
                      onClick={() => setInlineAskScope('paper')}
                    >
                      全文
                    </button>
                    <button
                      type="button"
                      className={`pl-tab ${inlineAskScope === 'page' ? 'pl-tab-active' : ''}`}
                      style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                      disabled={sendingInlineAsk}
                      onClick={() => setInlineAskScope('page')}
                    >
                      当前页 p.{currentPage}
                    </button>
                  </div>
                </div>
                <textarea
                  className="pl-textarea"
                  style={{ minHeight: 54, background: 'var(--bg-primary)' }}
                  disabled={!canMessage || sendingInlineAsk}
                  value={inlineAskText}
                  onChange={(e) => setInlineAskText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void submitInlineAsk();
                    }
                  }}
                  placeholder={
                    canMessage
                      ? '问整篇论文或当前页的任意问题，回答将自动同步到这里并可勾选入笔记…（Cmd/Ctrl+Enter）'
                      : '请在对话侧边栏中打开以联动 Agent'
                  }
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="pl-field-hint">默认标星纳入笔记，可随时点击右侧星标取消</span>
                  <button
                    type="button"
                    className="pl-btn pl-btn-primary"
                    style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
                    disabled={!canMessage || sendingInlineAsk || !inlineAskText.trim()}
                    onClick={() => void submitInlineAsk()}
                  >
                    <Send size={11} /> {sendingInlineAsk ? '发送中...' : `发给 ${hostLabel}`}
                  </button>
                </div>
              </div>

              <div className="pl-info-banner" style={{ fontSize: 11.5 }}>
                标星的问答会在整理 Obsidian 笔记时被纳入「阅读问答精选」，并参与生成开头的「核心摘要」与汇报 PPT。
              </div>
              {record.qa.length === 0 ? (
                <div className="pl-empty">
                  可在上方直接针对全文提问，或在阅读中点击顶部「问论文」、划词「问 Agent」与「框选公式」，有价值的问答都会沉淀在这里。
                </div>
              ) : (
                record.qa.map((item) => {
                  const kind = item.kind || (item.snipPath ? 'snip' : item.selectedText ? 'selection' : 'general');
                  const isWholePaper = kind === 'general' && item.scope !== 'page';
                  const chipLabel = isWholePaper
                    ? '全文提问'
                    : kind === 'general'
                      ? `p.${item.page} · 页面提问`
                      : kind === 'snip'
                        ? `p.${item.page} · 公式/图表`
                        : `p.${item.page} · 划词`;
                  return (
                    <div
                      key={item.id}
                      className="pl-note-card"
                      style={{
                        borderLeftColor: item.meaningful ? 'var(--accent)' : 'var(--border-primary)',
                        opacity: item.meaningful ? 1 : 0.65,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <button
                          className="pl-chip"
                          title={isWholePaper ? `提问时阅读至第 ${item.page} 页，点击跳转` : `跳转至第 ${item.page} 页`}
                          onClick={() => {
                            onJumpToPage(item.page);
                            onClose();
                          }}
                        >
                          {chipLabel}
                        </button>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            className={`pl-btn ${item.meaningful ? 'pl-btn-active' : ''}`}
                            style={{ height: 22, fontSize: 11 }}
                            title="切换是否纳入 Obsidian 笔记"
                            onClick={() => onToggleQaMeaningful(item)}
                          >
                            <Star size={12} fill={item.meaningful ? 'currentColor' : 'none'} />
                            {item.meaningful ? '纳入笔记' : '已忽略'}
                          </button>
                          <button
                            className="pl-btn pl-btn-icon"
                            style={{ height: 22, width: 22 }}
                            onClick={() => onDeleteQa(item.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>Q: {item.question}</div>
                      {item.selectedText && <div className="pl-note-quote">{item.selectedText}</div>}
                      {item.snipPath && (
                        <div className="pl-field-hint">已附带公式/图表截图</div>
                      )}
                      {item.answer ? (
                        <MathText text={item.answer} className="pl-note-zh" />
                      ) : (
                        <div className="pl-field-hint">
                          答案保存在左侧对话流中；等待 Agent 同步，或在点击「AI 整理到 Obsidian」时自动提炼补全。
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>

        <div className="pl-drawer-foot">
          {!obsidianConfigured && (
            <div className="pl-field-hint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>尚未指定默认 Obsidian Vault 目录</span>
              <button className="pl-btn" style={{ height: 22 }} onClick={onOpenSettings}>
                去设置
              </button>
            </div>
          )}

          {record.lastObsidianPath && obsidianNoteExists && (
            <button
              className="pl-btn pl-btn-outline"
              style={{ justifyContent: 'space-between', width: '100%' }}
              onClick={() => onOpenObsidianFile(record.lastObsidianPath!)}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                已写入：{baseName(record.lastObsidianPath!)}
              </span>
              <ExternalLink size={12} />
            </button>
          )}

          <button
            className="pl-btn pl-btn-primary"
            style={{ width: '100%', height: 34 }}
            disabled={!canMessage || busyExport}
            title={canMessage ? '交由左侧 Agent 汇总核心摘要、补全中英对照与精选问答并写入 Obsidian' : '请在对话侧边栏中打开以联动 Agent'}
            onClick={async () => {
              setBusyExport(true);
              try {
                await onSynthesizeObsidian();
              } finally {
                setBusyExport(false);
              }
            }}
          >
            <Sparkles size={14} /> AI 整理核心摘要并写入 Obsidian
          </button>

          <button
            className="pl-btn pl-btn-ppt"
            style={{ width: '100%', height: 32 }}
            disabled={!canMessage || busyExport}
            title={
              canMessage
                ? '基于已写好的 Obsidian 笔记（或当前高亮问答与 PDF）联动 ppt-master 等 Skill 生成组会汇报 PPT'
                : '请在对话侧边栏中打开以联动 Agent'
            }
            onClick={onOpenPresentationModal}
          >
            <Presentation size={14} /> 基于笔记生成组会汇报 PPT
          </button>

          <button
            className="pl-btn pl-btn-outline"
            style={{ width: '100%', height: 30 }}
            disabled={busyExport}
            onClick={async () => {
              setBusyExport(true);
              try {
                await onExportRawObsidian();
              } finally {
                setBusyExport(false);
              }
            }}
          >
            <FileDown size={13} /> 直接导出当前中英批注到 Obsidian
          </button>
        </div>
      </aside>
    </>
  );
};
