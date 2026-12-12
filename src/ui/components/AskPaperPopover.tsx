import React, { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Send, X } from 'lucide-react';
import type { QaScope } from '../types.js';

interface AskPaperPopoverProps {
  paperTitle: string;
  currentPage: number;
  hostLabel: string;
  canMessage: boolean;
  onAsk: (question: string, scope: QaScope) => Promise<boolean>;
  onClose: () => void;
}

export const AskPaperPopover: React.FC<AskPaperPopoverProps> = ({
  paperTitle,
  currentPage,
  hostLabel,
  canMessage,
  onAsk,
  onClose,
}) => {
  const [scope, setScope] = useState<QaScope>('paper');
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const quickPrompts: Array<{ label: string; text: string; scope: QaScope }> = [
    {
      label: '全文核心思路',
      text: '请梳理这篇论文的研究痛点、核心方法脉络与主要创新点。',
      scope: 'paper',
    },
    {
      label: '假设与局限',
      text: '这篇论文有哪些关键隐含假设、理论或实验局限及适用边界？',
      scope: 'paper',
    },
    {
      label: `解读当前页 p.${currentPage}`,
      text: `请结合全文脉络，帮我拆解第 ${currentPage} 页的核心内容、关键推导或图表结论。`,
      scope: 'page',
    },
    {
      label: '组会汇报重点',
      text: '如果要在组会汇报这篇论文，哪 3 个核心亮点最值得重点讲？听众可能会追问哪些问题？',
      scope: 'paper',
    },
  ];

  useEffect(() => {
    textareaRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, sending]);

  const handleSubmit = async () => {
    const trimmed = question.trim();
    if (!trimmed || !canMessage || sending) return;
    setSending(true);
    try {
      const sent = await onAsk(trimmed, scope);
      if (sent) {
        setQuestion('');
        onClose();
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="pl-ask-popover"
      role="dialog"
      aria-label="免划词提问"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="pl-popover-head">
        <div className="pl-popover-title">
          <MessageSquarePlus size={14} /> 问论文 · 联动 {hostLabel}
        </div>
        <button
          type="button"
          className="pl-btn pl-btn-icon"
          style={{ height: 24, width: 24 }}
          disabled={sending}
          onClick={onClose}
          title="关闭 (Esc)"
        >
          <X size={14} />
        </button>
      </div>

      <div className="pl-ask-popover-body">
        <div className="pl-ask-scope-row">
          <div className="pl-tabs" style={{ flex: '0 0 auto', padding: 2 }}>
            <button
              type="button"
              className={`pl-tab ${scope === 'paper' ? 'pl-tab-active' : ''}`}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
              disabled={sending}
              onClick={() => setScope('paper')}
            >
              整篇论文
            </button>
            <button
              type="button"
              className={`pl-tab ${scope === 'page' ? 'pl-tab-active' : ''}`}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
              disabled={sending}
              onClick={() => setScope('page')}
            >
              结合当前页 p.{currentPage}
            </button>
          </div>
          <span className="pl-ask-paper-tag" title={paperTitle}>
            {paperTitle}
          </span>
        </div>

        <div className="pl-chips">
          {quickPrompts.map((item) => (
            <button
              key={item.label}
              type="button"
              className="pl-chip"
              disabled={sending}
              onClick={() => {
                setScope(item.scope);
                setQuestion(item.text);
                textareaRef.current?.focus();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <textarea
          ref={textareaRef}
          className="pl-textarea"
          style={{ minHeight: 74 }}
          disabled={!canMessage || sending}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={
            canMessage
              ? '输入关于这篇论文的任意宏观或细节问题，无需划词…（Cmd/Ctrl+Enter 发送）'
              : '请在对话侧边栏中打开以联动 Agent'
          }
        />

        <div className="pl-ask-popover-foot">
          <span className="pl-field-hint">回答自动同步进「笔记 → 阅读问答」，可随时勾选纳入 Obsidian</span>
          <button
            type="button"
            className="pl-btn pl-btn-primary"
            style={{ height: 28, padding: '0 11px' }}
            disabled={!canMessage || sending || !question.trim()}
            onClick={() => void handleSubmit()}
          >
            <Send size={12} /> {sending ? '发送中...' : '发送提问'}
          </button>
        </div>
      </div>
    </div>
  );
};
