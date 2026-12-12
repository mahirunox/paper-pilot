import React, { useState } from 'react';
import { Check, FileSpreadsheet, FolderCheck, Plus, Star, Trash2, X } from 'lucide-react';
import { baseName } from '../pathUtils.js';
import { TemplatePicker } from './TemplatePicker.js';
import type {
  PresentationGenerateMode,
  PresentationPptxStrategy,
  PresentationSkillMode,
  PresentationTemplatePreset,
  PublicSettings,
  TranslatorProvider,
  TranslatorStatus,
} from '../types.js';

interface SettingsModalProps {
  settings: PublicSettings;
  translatorStatus: TranslatorStatus | null;
  detectedVaults: string[];
  callServer: <T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  translatorStatus,
  detectedVaults,
  callServer,
  onSave,
  onClose,
}) => {
  const [provider, setProvider] = useState<TranslatorProvider>(settings.translator.provider);
  const [agyModel, setAgyModel] = useState(settings.translator.agyModel || 'flash_lite');
  const [apiBaseUrl, setApiBaseUrl] = useState(settings.translator.apiBaseUrl || 'https://api.deepseek.com/v1');
  const [model, setModel] = useState(settings.translator.model || 'deepseek-chat');
  const [apiKey, setApiKey] = useState('');
  const [targetLang, setTargetLang] = useState(settings.translator.targetLang || '中文');
  const [domainHint, setDomainHint] = useState(settings.translator.domainHint || '');
  const [autoTranslateOnSelect, setAutoTranslateOnSelect] = useState(
    Boolean(settings.translator.autoTranslateOnSelect),
  );

  const [zoteroDir, setZoteroDir] = useState(settings.zotero.dataDir || '~/Zotero');
  const [linkedBase, setLinkedBase] = useState(settings.zotero.linkedAttachmentBaseDir || '');
  const [vaultDir, setVaultDir] = useState(settings.obsidian.vaultDir || '');
  const [notesSubdir, setNotesSubdir] = useState(settings.obsidian.notesSubdir || 'Paper Notes');
  const [pptSkillMode, setPptSkillMode] = useState<PresentationSkillMode>(
    settings.presentation?.skillMode || 'auto',
  );
  const [pptCustomSkillName, setPptCustomSkillName] = useState(
    settings.presentation?.customSkillName || '',
  );
  const [pptDefaultMode, setPptDefaultMode] = useState<PresentationGenerateMode>(
    settings.presentation?.defaultMode || 'default',
  );
  const [pptDefaultSlideRange, setPptDefaultSlideRange] = useState(
    settings.presentation?.defaultSlideRange || '10-14',
  );
  const [pptDefaultPptxStrategy, setPptDefaultPptxStrategy] = useState<PresentationPptxStrategy>(
    settings.presentation?.defaultPptxStrategy || 'fill_native',
  );
  const [pptTemplates, setPptTemplates] = useState<PresentationTemplatePreset[]>(
    settings.presentation?.templates || [],
  );
  const [pptDefaultTemplateId, setPptDefaultTemplateId] = useState(
    settings.presentation?.defaultTemplateId || '',
  );
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleProviderChange = (next: TranslatorProvider) => {
    setProvider(next);
    const preset = translatorStatus?.apiPresets.find((p) => p.provider === next);
    if (preset) {
      setApiBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const translatorPatch: Record<string, unknown> = {
        provider,
        agyModel,
        apiBaseUrl,
        model,
        targetLang,
        domainHint,
        autoTranslateOnSelect,
      };
      if (apiKey.trim()) {
        translatorPatch.apiKey = apiKey.trim();
      }
      await onSave({
        translator: translatorPatch,
        zotero: {
          dataDir: zoteroDir.trim(),
          linkedAttachmentBaseDir: linkedBase.trim(),
        },
        obsidian: {
          vaultDir: vaultDir.trim(),
          notesSubdir: notesSubdir.trim(),
        },
        presentation: {
          skillMode: pptSkillMode,
          customSkillName: pptCustomSkillName.trim(),
          defaultMode: pptDefaultMode,
          defaultSlideRange: pptDefaultSlideRange,
          defaultPptxStrategy: pptDefaultPptxStrategy,
          templates: pptTemplates,
          defaultTemplateId: pptDefaultTemplateId,
        },
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const showApiFields =
    provider === 'deepseek' ||
    provider === 'gemini_api' ||
    provider === 'ollama' ||
    provider === 'openai_compatible';

  return (
    <div className="pl-modal-backdrop" onClick={onClose}>
      <form className="pl-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="pl-drawer-head">
          <div className="pl-drawer-title">Paper Pilot 设置</div>
          <button type="button" className="pl-btn pl-btn-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="pl-drawer-body" style={{ gap: 14 }}>
          <div className="pl-field">
            <label className="pl-field-label">划词翻译引擎</label>
            <select
              className="pl-select"
              value={provider}
              onChange={(e) => handleProviderChange(e.target.value as TranslatorProvider)}
            >
              <option value="free_google">免费快译（免 Key，开箱即用）</option>
              <option value="deepseek">DeepSeek API（高性价比学术翻译，推荐）</option>
              <option value="gemini_api">Google Gemini API</option>
              <option value="ollama">Ollama 本地模型（免 Key）</option>
              <option value="openai_compatible">自定义 OpenAI 兼容 API（SiliconFlow / OpenRouter 等）</option>
              <option value="agy_flash">AGY 内置极速 Flash 模型（需宿主开放后台 Token）</option>
            </select>
          </div>

          {provider === 'agy_flash' && (
            <div className="pl-field">
              <label className="pl-field-label">AGY 模型档位 / ID</label>
              <select
                className="pl-select"
                value={agyModel}
                onChange={(e) => setAgyModel(e.target.value)}
              >
                {(translatorStatus?.agyDefaultModels || [
                  { id: 'flash_lite', label: 'AGY Flash Lite（最轻量极速）', note: '' },
                  { id: 'flash', label: 'AGY Flash（标准极速）', note: '' },
                  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)', note: '' },
                ]).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div
                className={translatorStatus?.agyFlashAvailable ? 'pl-info-banner' : 'pl-field-hint'}
                style={{ marginTop: 4 }}
              >
                {translatorStatus?.agyFlashAvailable
                  ? `状态正常：${translatorStatus.agyFlashReason}`
                  : translatorStatus?.agyFlashReason ||
                    '如当前 MCP 进程未注入 AGY 后台会话 Token，翻译弹窗会提供一键「发给左侧 AGY 翻译」，也可切换至 DeepSeek 或免费快译。'}
              </div>
            </div>
          )}

          {showApiFields && (
            <>
              <div className="pl-field">
                <label className="pl-field-label">API Base URL</label>
                <input
                  className="pl-input"
                  value={apiBaseUrl}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="pl-field">
                  <label className="pl-field-label">模型名称</label>
                  <input
                    className="pl-input"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="deepseek-chat"
                  />
                </div>
                <div className="pl-field">
                  <label className="pl-field-label">
                    API Key {settings.translator.hasApiKey ? '（已安全保存）' : ''}
                  </label>
                  <input
                    type="password"
                    className="pl-input"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      provider === 'ollama'
                        ? '本地 Ollama 无需填写'
                        : settings.translator.hasApiKey
                          ? '留空则沿用已保存的 Key'
                          : 'sk-...'
                    }
                  />
                </div>
              </div>
              <div className="pl-field-hint">
                API Key 仅以 0600 权限保存在本机插件数据目录，绝不会暴露给对话模型。
              </div>
            </>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 8 }}>
            <div className="pl-field">
              <label className="pl-field-label">目标语言</label>
              <input
                className="pl-input"
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value)}
              />
            </div>
            <div className="pl-field">
              <label className="pl-field-label">学科领域提示</label>
              <input
                className="pl-input"
                value={domainHint}
                onChange={(e) => setDomainHint(e.target.value)}
                placeholder="例如：统计学、强化学习、优化理论"
              />
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-secondary)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={autoTranslateOnSelect}
              onChange={(e) => setAutoTranslateOnSelect(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span className="pl-field-label">划词即译（选中文本后自动弹出译文）</span>
              <span className="pl-field-hint">
                默认关闭，避免仅做高亮或提问时误消耗付费 API 额度；也可随时在顶部阅读工具栏一键开关。
              </span>
            </span>
          </label>

          <hr style={{ border: 0, borderTop: '1px solid var(--border-secondary)', margin: 0 }} />

          <div className="pl-field">
            <label className="pl-field-label">Zotero 数据目录</label>
            <input
              className="pl-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              value={zoteroDir}
              onChange={(e) => setZoteroDir(e.target.value)}
              placeholder="~/Zotero"
            />
            <div className="pl-field-hint">包含 zotero.sqlite 与 storage/ 的目录（默认 ~/Zotero）。</div>
          </div>

          <div className="pl-field">
            <label className="pl-field-label">Zotero 链接附件根目录（可选，ZotFile / Attanger 用户）</label>
            <input
              className="pl-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              value={linkedBase}
              onChange={(e) => setLinkedBase(e.target.value)}
              placeholder="如未使用相对路径链接附件，留空即可"
            />
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--border-secondary)', margin: 0 }} />

          <div className="pl-field">
            <label className="pl-field-label">Obsidian Vault 根目录</label>
            {detectedVaults.length > 0 && (
              <div className="pl-chips" style={{ marginBottom: 4 }}>
                {detectedVaults.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className="pl-chip"
                    style={
                      vaultDir === v
                        ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                        : undefined
                    }
                    onClick={() => setVaultDir(v)}
                  >
                    {baseName(v)}
                  </button>
                ))}
              </div>
            )}
            <input
              className="pl-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              value={vaultDir}
              onChange={(e) => setVaultDir(e.target.value)}
              placeholder="/path/to/your/Obsidian Vault"
            />
          </div>

          <div className="pl-field">
            <label className="pl-field-label">笔记存放子目录</label>
            <input
              className="pl-input"
              value={notesSubdir}
              onChange={(e) => setNotesSubdir(e.target.value)}
              placeholder="Paper Notes（留空则直接写入 Vault 根目录）"
            />
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--border-secondary)', margin: 0 }} />

          <div className="pl-field">
            <label className="pl-field-label">组会 PPT 联动 Skill</label>
            <select
              className="pl-select"
              value={pptSkillMode}
              onChange={(e) => setPptSkillMode(e.target.value as PresentationSkillMode)}
            >
              <option value="auto">自动检测已安装 PPT Skill（优先 ppt-master，默认）</option>
              <option value="ppt-master">固定使用 ppt-master Skill</option>
              <option value="custom">自定义 PPT Skill 名称</option>
            </select>
            <div className="pl-field-hint">
              装有 ppt-master 等制作演示文稿的 Skill 时，可直接基于 Obsidian 笔记与框选图表制作组会 PPT。
            </div>
          </div>

          {pptSkillMode === 'custom' && (
            <div className="pl-field">
              <label className="pl-field-label">自定义 PPT Skill 名称</label>
              <input
                className="pl-input"
                value={pptCustomSkillName}
                onChange={(e) => setPptCustomSkillName(e.target.value)}
                placeholder="例如：pptx、slidev、marp、beamer"
              />
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div className="pl-field">
              <label className="pl-field-label">默认 PPT 生成模式</label>
              <select
                className="pl-select"
                value={pptDefaultMode}
                onChange={(e) => setPptDefaultMode(e.target.value as PresentationGenerateMode)}
              >
                <option value="default">精雕规划（Default）</option>
                <option value="quick">快速出稿（Quick）</option>
              </select>
            </div>
            <div className="pl-field">
              <label className="pl-field-label">默认目标页数</label>
              <select
                className="pl-select"
                value={pptDefaultSlideRange}
                onChange={(e) => setPptDefaultSlideRange(e.target.value)}
              >
                <option value="6-8">6-8 页</option>
                <option value="8-10">8-10 页</option>
                <option value="10-14">10-14 页（推荐）</option>
                <option value="15-20">15-20 页</option>
              </select>
            </div>
          </div>

          <div className="pl-field">
            <label className="pl-field-label">原生 .pptx 模板默认套用方式</label>
            <select
              className="pl-select"
              value={pptDefaultPptxStrategy}
              onChange={(e) => setPptDefaultPptxStrategy(e.target.value as PresentationPptxStrategy)}
            >
              <option value="fill_native">套用原生模板填入（保留学校原版母版与页面设计，推荐）</option>
              <option value="style_reference">仅参考模板视觉风格重新设计每一页</option>
            </select>
          </div>

          <div className="pl-field">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label className="pl-field-label">常用 PPT 模板预设（学校 .pptx 或模板工作区）</label>
              <button
                type="button"
                className="pl-btn pl-btn-outline"
                style={{ height: 22, fontSize: 11 }}
                onClick={() => setShowTemplatePicker((v) => !v)}
              >
                <Plus size={11} /> {showTemplatePicker ? '收起添加' : '浏览添加模板'}
              </button>
            </div>
            <div className="pl-field-hint">
              提前把学校或课题组常用的 .pptx 模板保存在这里并设为默认，以后每次生成组会 PPT 自动选用，无需重复发给 Agent。
            </div>

            {pptTemplates.length > 0 && (
              <div className="pl-tpl-list" style={{ marginTop: 4 }}>
                {pptTemplates.map((tpl) => {
                  const isDefault = pptDefaultTemplateId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      className={`pl-tpl-item ${isDefault ? 'pl-tpl-item-active' : ''}`}
                    >
                      <div className="pl-tpl-item-main">
                        <span className="pl-tpl-item-title">
                          {tpl.kind === 'pptx' ? (
                            <FileSpreadsheet size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                          ) : (
                            <FolderCheck size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                          )}
                          <span>{tpl.name}</span>
                          <span className="pl-tag">
                            {tpl.kind === 'pptx' ? '.pptx 原生' : '模板工作区'}
                          </span>
                        </span>
                        <span className="pl-tpl-item-path" title={tpl.path}>
                          {tpl.path}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className={`pl-btn ${isDefault ? 'pl-btn-active' : ''}`}
                          style={{ height: 22, fontSize: 11 }}
                          title={isDefault ? '点击取消默认模板' : '设为默认模板'}
                          onClick={() => setPptDefaultTemplateId(isDefault ? '' : tpl.id)}
                        >
                          <Star size={11} fill={isDefault ? 'currentColor' : 'none'} />
                          {isDefault ? '默认' : '设默认'}
                        </button>
                        <button
                          type="button"
                          className="pl-btn pl-btn-icon"
                          style={{ height: 22, width: 22 }}
                          title="删除模板预设"
                          onClick={() => {
                            setPptTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
                            if (pptDefaultTemplateId === tpl.id) {
                              setPptDefaultTemplateId('');
                            }
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {showTemplatePicker && (
              <div style={{ marginTop: 4 }}>
                <TemplatePicker
                  callServer={callServer}
                  defaultCheckedAsDefault={pptTemplates.length === 0 || !pptDefaultTemplateId}
                  onAddTemplate={async (preset, setAsDefault) => {
                    const existing = pptTemplates.find((item) => item.path === preset.path);
                    const id = existing
                      ? existing.id
                      : `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
                    setPptTemplates((prev) =>
                      existing
                        ? prev.map((item) => (item.id === id ? { ...preset, id } : item))
                        : [...prev, { ...preset, id }],
                    );
                    if (setAsDefault) {
                      setPptDefaultTemplateId(id);
                    }
                    setShowTemplatePicker(false);
                  }}
                  onCancel={() => setShowTemplatePicker(false)}
                />
              </div>
            )}
          </div>
        </div>

        <div className="pl-drawer-foot" style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
          <button type="button" className="pl-btn pl-btn-outline" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="pl-btn pl-btn-primary" disabled={saving}>
            <Check size={13} /> {saving ? '保存中...' : '保存设置'}
          </button>
        </div>
      </form>
    </div>
  );
};
