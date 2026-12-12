import React, { useState } from 'react';
import {
  AlertTriangle,
  FileCheck2,
  FileSpreadsheet,
  FolderCheck,
  Plus,
  Presentation,
  Send,
  Settings,
  Star,
  X,
} from 'lucide-react';
import { baseName } from '../pathUtils.js';
import { TemplatePicker } from './TemplatePicker.js';
import type {
  PaperRecord,
  PresentationGenerateMode,
  PresentationPptxStrategy,
  PresentationScenario,
  PresentationSettings,
  PresentationTemplatePreset,
} from '../types.js';

export interface PresentationRequestOptions {
  scenario: PresentationScenario;
  generateMode: PresentationGenerateMode;
  slideRange: string;
  language: string;
  writeObsidianFirst: boolean;
  includeSnips: boolean;
  selectedTemplate: PresentationTemplatePreset | null;
  pptxStrategy: PresentationPptxStrategy;
  extraFocus: string;
}

interface PresentationModalProps {
  record: PaperRecord;
  obsidianNoteExists: boolean;
  obsidianConfigured: boolean;
  presentationSettings: PresentationSettings;
  hostLabel: string;
  canMessage: boolean;
  callServer: <T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  onSaveTemplates: (
    templates: PresentationTemplatePreset[],
    defaultTemplateId: string,
  ) => Promise<void>;
  onSubmit: (options: PresentationRequestOptions) => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}

const SCENARIO_OPTIONS: Array<{
  id: PresentationScenario;
  label: string;
  desc: string;
}> = [
  {
    id: 'group_meeting',
    label: '组会精读汇报',
    desc: '背景痛点 → 方法直觉 → 实验消融 → 局限与本组启发',
  },
  {
    id: 'quick_share',
    label: '5–8 分钟快讲',
    desc: '精炼核心问题、关键创新与主结论，节奏紧凑',
  },
  {
    id: 'deep_dive',
    label: '深度方法拆解',
    desc: '聚焦理论框架、公式推导、算法细节与批判性讨论',
  },
];

const SLIDE_RANGE_OPTIONS = ['6-8', '8-10', '10-14', '15-20'];

const LANGUAGE_OPTIONS = [
  '中文（保留关键英文术语）',
  '全英文',
  '中英双语',
];

function formatSkillLabel(settings: PresentationSettings): string {
  if (settings.skillMode === 'ppt-master') return 'ppt-master Skill';
  if (settings.skillMode === 'custom') {
    return settings.customSkillName.trim()
      ? `自定义：${settings.customSkillName.trim()}`
      : '自定义 PPT Skill（未填写名称）';
  }
  return '自动检测（优先 ppt-master）';
}

export const PresentationModal: React.FC<PresentationModalProps> = ({
  record,
  obsidianNoteExists,
  obsidianConfigured,
  presentationSettings,
  hostLabel,
  canMessage,
  callServer,
  onSaveTemplates,
  onSubmit,
  onOpenSettings,
  onClose,
}) => {
  const hasObsidianNote = Boolean(record.lastObsidianPath && obsidianNoteExists);
  const meaningfulQaCount = record.qa.filter((item) => item.meaningful).length;
  const snipCount = record.qa.filter((item) => Boolean(item.snipPath)).length;
  const templates = presentationSettings.templates || [];

  const [selectedTemplateId, setSelectedTemplateId] = useState(
    presentationSettings.defaultTemplateId || '',
  );
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [pptxStrategy, setPptxStrategy] = useState<PresentationPptxStrategy>(
    presentationSettings.defaultPptxStrategy || 'fill_native',
  );
  const [scenario, setScenario] = useState<PresentationScenario>(
    presentationSettings.defaultScenario || 'group_meeting',
  );
  const [generateMode, setGenerateMode] = useState<PresentationGenerateMode>(
    presentationSettings.defaultMode || 'default',
  );
  const [slideRange, setSlideRange] = useState(
    presentationSettings.defaultSlideRange || '10-14',
  );
  const [language, setLanguage] = useState(
    presentationSettings.defaultLanguage || LANGUAGE_OPTIONS[0],
  );
  const [writeObsidianFirst, setWriteObsidianFirst] = useState(false);
  const [includeSnips, setIncludeSnips] = useState(snipCount > 0);
  const [extraFocus, setExtraFocus] = useState('');
  const [sending, setSending] = useState(false);

  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) || null;
  const isNativePptxSelected = selectedTemplate?.kind === 'pptx';

  const handleAddTemplate = async (
    preset: Omit<PresentationTemplatePreset, 'id'>,
    setAsDefault: boolean,
  ) => {
    const existing = templates.find((t) => t.path === preset.path);
    const id = existing
      ? existing.id
      : `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nextTemplates = existing
      ? templates.map((t) => (t.id === id ? { ...preset, id } : t))
      : [...templates, { ...preset, id }];
    const nextDefaultId = setAsDefault ? id : presentationSettings.defaultTemplateId || '';
    await onSaveTemplates(nextTemplates, nextDefaultId);
    setSelectedTemplateId(id);
    setShowTemplatePicker(false);
  };

  const handleSetSelectedAsDefault = async (templateId: string) => {
    await onSaveTemplates(templates, templateId);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMessage || sending) return;
    setSending(true);
    try {
      await onSubmit({
        scenario,
        generateMode,
        slideRange,
        language,
        writeObsidianFirst: !hasObsidianNote && writeObsidianFirst,
        includeSnips: snipCount > 0 && includeSnips,
        selectedTemplate,
        pptxStrategy,
        extraFocus: extraFocus.trim(),
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="pl-modal-backdrop" onClick={() => !sending && onClose()}>
      <form className="pl-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="pl-drawer-head">
          <div className="pl-drawer-title">
            <Presentation size={15} /> 基于笔记生成组会汇报 PPT
          </div>
          <button
            type="button"
            className="pl-btn pl-btn-icon"
            disabled={sending}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="pl-drawer-body" style={{ gap: 12 }}>
          {hasObsidianNote ? (
            <div className="pl-info-banner" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <FileCheck2 size={14} style={{ flexShrink: 0, color: 'var(--accent)' }} />
                <span>已关联 Obsidian 笔记：{baseName(record.lastObsidianPath!)}</span>
              </div>
              <div className="pl-field-hint" style={{ color: 'var(--text-secondary)' }}>
                将以该 Markdown（含你的手写补充）为主干，并结合 {record.annotations.length} 条批注、
                {meaningfulQaCount} 条精选问答{snipCount > 0 ? `、${snipCount} 张框选截图` : ''}与原文 PDF 制作 PPT。
              </div>
            </div>
          ) : (
            <div className="pl-warn-banner">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontWeight: 600 }}>尚未导出过这篇论文的 Obsidian 笔记（.md）</div>
                  <div style={{ fontSize: 11.5, opacity: 0.92 }}>
                    可直接基于当前 {record.annotations.length} 条高亮批注、{meaningfulQaCount} 条阅读问答与原文 PDF 起稿，也可勾选下方选项先自动生成并写入笔记。
                  </div>
                </div>
              </div>

              <label className="pl-check-row" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={writeObsidianFirst}
                  disabled={sending}
                  onChange={(e) => setWriteObsidianFirst(e.target.checked)}
                />
                <span>
                  <strong>先一键写入 Obsidian 笔记再生成 PPT</strong>
                  {writeObsidianFirst && !obsidianConfigured && (
                    <span className="pl-field-hint" style={{ display: 'block', marginTop: 2 }}>
                      尚未配置默认 Obsidian Vault，Agent 会先检查可用目录或向你确认保存路径。
                    </span>
                  )}
                </span>
              </label>
            </div>
          )}

          {/* PPT Template selector */}
          <div className="pl-field">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label className="pl-field-label">PPT 模板（支持提前保存学校 .pptx 或模板工作区）</label>
              <button
                type="button"
                className="pl-btn pl-btn-outline"
                style={{ height: 22, fontSize: 11 }}
                disabled={sending}
                onClick={() => setShowTemplatePicker((v) => !v)}
              >
                <Plus size={11} /> {showTemplatePicker ? '收起添加' : '添加模板'}
              </button>
            </div>

            <div className="pl-tpl-list">
              <button
                type="button"
                disabled={sending}
                className={`pl-tpl-item ${selectedTemplateId === '' ? 'pl-tpl-item-active' : ''}`}
                onClick={() => setSelectedTemplateId('')}
              >
                <span className="pl-tpl-item-main">
                  <span className="pl-tpl-item-title">不使用模板（由 Skill 自由设计）</span>
                  <span className="pl-field-hint">
                    {templates.length === 0
                      ? '可点右上角「添加模板」保存学校/课题组常用 .pptx，以后每次自动选中'
                      : '本次忽略预设模板，按论文内容自由设计版式'}
                  </span>
                </span>
              </button>

              {templates.map((tpl) => {
                const isSelected = selectedTemplateId === tpl.id;
                const isDefault = presentationSettings.defaultTemplateId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className={`pl-tpl-item ${isSelected ? 'pl-tpl-item-active' : ''}`}
                  >
                    <button
                      type="button"
                      className="pl-tpl-item-main"
                      disabled={sending}
                      onClick={() => setSelectedTemplateId(tpl.id)}
                    >
                      <span className="pl-tpl-item-title">
                        {tpl.kind === 'pptx' ? (
                          <FileSpreadsheet size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        ) : (
                          <FolderCheck size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {tpl.name}
                        </span>
                        <span className="pl-tag">
                          {tpl.kind === 'pptx' ? '.pptx 原生' : '模板工作区'}
                        </span>
                        {isDefault && (
                          <span className="pl-tag" style={{ color: 'var(--accent)', background: 'var(--accent-soft)' }}>
                            默认
                          </span>
                        )}
                      </span>
                      <span className="pl-tpl-item-path" title={tpl.path}>
                        {tpl.path}
                      </span>
                    </button>
                    {!isDefault && (
                      <button
                        type="button"
                        className="pl-btn"
                        style={{ height: 22, fontSize: 11, flexShrink: 0 }}
                        title="设为默认模板（后续生成 PPT 自动选中）"
                        disabled={sending}
                        onClick={() => void handleSetSelectedAsDefault(tpl.id)}
                      >
                        <Star size={11} /> 设为默认
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {showTemplatePicker && (
              <TemplatePicker
                callServer={callServer}
                onAddTemplate={handleAddTemplate}
                onCancel={() => setShowTemplatePicker(false)}
                defaultCheckedAsDefault={templates.length === 0 || !presentationSettings.defaultTemplateId}
              />
            )}
          </div>

          <div className="pl-field">
            <label className="pl-field-label">汇报场景与结构模板</label>
            <div className="pl-option-grid pl-option-grid-3">
              {SCENARIO_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={sending}
                  className={`pl-option-card ${scenario === opt.id ? 'pl-option-card-active' : ''}`}
                  onClick={() => setScenario(opt.id)}
                >
                  <span className="pl-option-card-title">{opt.label}</span>
                  <span className="pl-option-card-desc">{opt.desc}</span>
                </button>
              ))}
            </div>
          </div>

          {isNativePptxSelected ? (
            <div className="pl-field">
              <label className="pl-field-label">原生 .pptx 模板套用方式（适配 ppt-master）</label>
              <div className="pl-option-grid pl-option-grid-2">
                <button
                  type="button"
                  disabled={sending}
                  className={`pl-option-card ${pptxStrategy === 'fill_native' ? 'pl-option-card-active' : ''}`}
                  onClick={() => setPptxStrategy('fill_native')}
                >
                  <span className="pl-option-card-title">套用原生模板填入（推荐）</span>
                  <span className="pl-option-card-desc">
                    保留学校原版母版、Logo 与页面设计，将笔记精准填入（Edit Native PPTX）
                  </span>
                </button>
                <button
                  type="button"
                  disabled={sending}
                  className={`pl-option-card ${pptxStrategy === 'style_reference' ? 'pl-option-card-active' : ''}`}
                  onClick={() => setPptxStrategy('style_reference')}
                >
                  <span className="pl-option-card-title">仅参考风格重新设计</span>
                  <span className="pl-option-card-desc">
                    沿用该模板配色与学术视觉气质重新排布每一页（Generate PPTX）
                  </span>
                </button>
              </div>
              {pptxStrategy === 'style_reference' && (
                <div className="pl-tabs" style={{ marginTop: 4 }}>
                  <button
                    type="button"
                    disabled={sending}
                    className={`pl-tab ${generateMode === 'default' ? 'pl-tab-active' : ''}`}
                    onClick={() => setGenerateMode('default')}
                  >
                    精雕规划（Default）
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    className={`pl-tab ${generateMode === 'quick' ? 'pl-tab-active' : ''}`}
                    onClick={() => setGenerateMode('quick')}
                  >
                    快速出稿（Quick）
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="pl-field">
              <label className="pl-field-label">
                PPT 生成模式（适配 ppt-master 路由）
              </label>
              <div className="pl-option-grid pl-option-grid-2">
                <button
                  type="button"
                  disabled={sending}
                  className={`pl-option-card ${generateMode === 'default' ? 'pl-option-card-active' : ''}`}
                  onClick={() => setGenerateMode('default')}
                >
                  <span className="pl-option-card-title">精雕规划（Default）</span>
                  <span className="pl-option-card-desc">分步确认大纲、风格与版式，适合正式组会汇报</span>
                </button>
                <button
                  type="button"
                  disabled={sending}
                  className={`pl-option-card ${generateMode === 'quick' ? 'pl-option-card-active' : ''}`}
                  onClick={() => setGenerateMode('quick')}
                >
                  <span className="pl-option-card-title">快速出稿（Quick）</span>
                  <span className="pl-option-card-desc">跳过策略确认环节，直接生成可编辑 .pptx</span>
                </button>
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.35fr', gap: 8 }}>
            <div className="pl-field">
              <label className="pl-field-label">目标页数</label>
              <select
                className="pl-select"
                value={slideRange}
                disabled={sending}
                onChange={(e) => setSlideRange(e.target.value)}
              >
                {SLIDE_RANGE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt} 页{opt === '10-14' ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="pl-field">
              <label className="pl-field-label">PPT 展示语言</label>
              <select
                className="pl-select"
                value={language}
                disabled={sending}
                onChange={(e) => setLanguage(e.target.value)}
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="pl-ppt-skill-bar">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                联动 Skill：{formatSkillLabel(presentationSettings)}
              </span>
              <span className="pl-field-hint">
                未安装 PPT Skill 时会自动提示安装指引并可先输出结构化逐页大纲
              </span>
            </div>
            <button
              type="button"
              className="pl-btn pl-btn-outline"
              style={{ height: 24, fontSize: 11, flexShrink: 0 }}
              disabled={sending}
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            >
              <Settings size={11} /> 更改设置
            </button>
          </div>

          {snipCount > 0 && (
            <label className="pl-check-row">
              <input
                type="checkbox"
                checked={includeSnips}
                disabled={sending}
                onChange={(e) => setIncludeSnips(e.target.checked)}
              />
              <span>附带本次阅读框选的 {snipCount} 张公式/图表截图作为 PPT 配图素材</span>
            </label>
          )}

          <div className="pl-field">
            <label className="pl-field-label">本次汇报补充重点（可选）</label>
            <textarea
              className="pl-textarea"
              style={{ minHeight: 52 }}
              disabled={sending}
              value={extraFocus}
              onChange={(e) => setExtraFocus(e.target.value)}
              placeholder="例如：重点讲 Section 3 的核心推导，实验只保留主表与消融结论，最后一页结合我们课题组方向展开讨论…"
            />
          </div>
        </div>

        <div className="pl-drawer-foot" style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="pl-btn pl-btn-outline"
            disabled={sending}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="submit"
            className="pl-btn pl-btn-primary"
            disabled={!canMessage || sending}
          >
            <Send size={13} /> {sending ? '发送中...' : `发给 ${hostLabel} 生成 PPT`}
          </button>
        </div>
      </form>
    </div>
  );
};
