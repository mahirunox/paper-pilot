import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUp, Check, FileSpreadsheet, Folder, FolderCheck, Loader2, X } from 'lucide-react';
import { baseName } from '../pathUtils.js';
import type {
  PresentationTemplateKind,
  PresentationTemplatePreset,
  TemplateDirEntry,
} from '../types.js';

interface TemplatePickerProps {
  callServer: <T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  onAddTemplate: (
    preset: Omit<PresentationTemplatePreset, 'id'>,
    setAsDefault: boolean,
  ) => Promise<void>;
  onCancel: () => void;
  defaultCheckedAsDefault?: boolean;
}

interface BrowseTemplatesResponse {
  currentDir: string;
  parentDir: string | null;
  currentIsTemplateWorkspace: boolean;
  quickRoots: Array<{ label: string; path: string }>;
  entries: TemplateDirEntry[];
}

interface InspectTemplateResponse {
  inspected: {
    resolvedPath: string;
    exists: boolean;
    kind: PresentationTemplateKind;
    isTemplateWorkspace: boolean;
    suggestedName: string;
    error?: string;
  };
}

export const TemplatePicker: React.FC<TemplatePickerProps> = ({
  callServer,
  onAddTemplate,
  onCancel,
  defaultCheckedAsDefault = true,
}) => {
  const [currentDir, setCurrentDir] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [currentIsWorkspace, setCurrentIsWorkspace] = useState(false);
  const [quickRoots, setQuickRoots] = useState<Array<{ label: string; path: string }>>([]);
  const [entries, setEntries] = useState<TemplateDirEntry[]>([]);
  const [loading, setLoading] = useState(false);

  const [pathInput, setPathInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [setAsDefault, setSetAsDefault] = useState(defaultCheckedAsDefault);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const browse = useCallback(
    async (dirPath?: string) => {
      setLoading(true);
      setError('');
      try {
        const res = await callServer<BrowseTemplatesResponse>(
          'app_browse_templates',
          dirPath ? { dirPath } : {},
        );
        setCurrentDir(res.currentDir || '');
        setParentDir(res.parentDir ?? null);
        setCurrentIsWorkspace(Boolean(res.currentIsTemplateWorkspace));
        setQuickRoots(Array.isArray(res.quickRoots) ? res.quickRoots : []);
        setEntries(Array.isArray(res.entries) ? res.entries : []);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [callServer],
  );

  useEffect(() => {
    void browse();
  }, [browse]);

  const selectCandidate = (targetPath: string, suggestedName?: string) => {
    setPathInput(targetPath);
    const derived =
      suggestedName ||
      baseName(targetPath).replace(/\.(pptx|potx)$/i, '') ||
      baseName(targetPath);
    setNameInput(derived);
    setError('');
  };

  const handleConfirm = async () => {
    const raw = pathInput.trim();
    if (!raw || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await callServer<InspectTemplateResponse>('app_browse_templates', {
        inspectPath: raw,
      });
      const info = res.inspected;
      if (!info || !info.exists || info.error) {
        setError(info?.error || `路径不存在或不支持：${raw}`);
        return;
      }
      const finalName = nameInput.trim() || info.suggestedName || baseName(info.resolvedPath);
      await onAddTemplate(
        {
          name: finalName,
          path: info.resolvedPath,
          kind: info.kind,
        },
        setAsDefault,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pl-tpl-picker">
      <div className="pl-tpl-picker-head">
        <span style={{ fontWeight: 600, fontSize: 12 }}>添加常用 PPT 模板（.pptx 文件或模板目录）</span>
        <button
          type="button"
          className="pl-btn pl-btn-icon"
          style={{ width: 22, height: 22 }}
          disabled={submitting}
          onClick={onCancel}
        >
          <X size={13} />
        </button>
      </div>

      <div className="pl-chips">
        {quickRoots.map((root) => (
          <button
            key={root.path}
            type="button"
            className="pl-chip"
            style={
              currentDir === root.path
                ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                : undefined
            }
            disabled={loading || submitting}
            onClick={() => void browse(root.path)}
          >
            {root.label}
          </button>
        ))}
        {parentDir && (
          <button
            type="button"
            className="pl-chip"
            disabled={loading || submitting}
            onClick={() => void browse(parentDir)}
          >
            <ArrowUp size={11} /> 上级目录
          </button>
        )}
      </div>

      <div className="pl-tpl-browser-bar">
        <span className="pl-tpl-dir-path" title={currentDir}>
          {currentDir || '正在读取目录...'}
        </span>
        {currentIsWorkspace && currentDir && (
          <button
            type="button"
            className="pl-btn pl-btn-active"
            style={{ height: 22, fontSize: 11, flexShrink: 0 }}
            onClick={() => selectCandidate(currentDir)}
          >
            <FolderCheck size={12} /> 选用此工作区
          </button>
        )}
      </div>

      <div className="pl-tpl-browser-list">
        {loading ? (
          <div className="pl-field-hint" style={{ padding: '16px 8px', textAlign: 'center' }}>
            <Loader2 size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
            正在扫描目录...
          </div>
        ) : entries.length === 0 ? (
          <div className="pl-field-hint" style={{ padding: '14px 8px', textAlign: 'center' }}>
            此目录下暂无 .pptx / .potx 文件或子目录，可切换目录或在下方直接粘贴路径。
          </div>
        ) : (
          entries.map((entry) => {
            const isSelected = pathInput === entry.path;
            return (
              <div
                key={entry.path}
                className={`pl-tpl-browser-row ${isSelected ? 'pl-tpl-browser-row-selected' : ''}`}
              >
                <button
                  type="button"
                  className="pl-tpl-browser-main"
                  onClick={() => {
                    if (entry.isDir) {
                      void browse(entry.path);
                    } else {
                      selectCandidate(entry.path);
                    }
                  }}
                >
                  {entry.isDir ? (
                    entry.isTemplateWorkspace ? (
                      <FolderCheck size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    ) : (
                      <Folder size={13} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                    )
                  ) : (
                    <FileSpreadsheet size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}
                  <span className="pl-tpl-browser-name">{entry.name}</span>
                  {entry.isTemplateWorkspace && (
                    <span className="pl-tag" style={{ color: 'var(--accent)', background: 'var(--accent-soft)' }}>
                      工作区
                    </span>
                  )}
                </button>
                {entry.isDir && entry.isTemplateWorkspace && (
                  <button
                    type="button"
                    className="pl-btn"
                    style={{ height: 22, fontSize: 11, flexShrink: 0 }}
                    onClick={() => selectCandidate(entry.path, entry.name)}
                  >
                    选用
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.35fr', gap: 6 }}>
        <div className="pl-field">
          <label className="pl-field-label" style={{ fontSize: 11 }}>
            模板名称
          </label>
          <input
            className="pl-input"
            style={{ height: 28, fontSize: 12 }}
            value={nameInput}
            disabled={submitting}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="例如：学校组会模板"
          />
        </div>
        <div className="pl-field">
          <label className="pl-field-label" style={{ fontSize: 11 }}>
            模板文件或目录路径（可直接粘贴）
          </label>
          <input
            className="pl-input"
            style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--font-mono)' }}
            value={pathInput}
            disabled={submitting}
            onChange={(e) => {
              const val = e.target.value;
              setPathInput(val);
              if (!nameInput.trim() && val.trim()) {
                setNameInput(baseName(val.trim()).replace(/\.(pptx|potx)$/i, ''));
              }
            }}
            placeholder="/path/to/学校汇报模板.pptx"
          />
        </div>
      </div>

      {error && (
        <div className="pl-error-banner" style={{ padding: '6px 8px', fontSize: 11.5 }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <label className="pl-check-row" style={{ fontSize: 11.5 }}>
          <input
            type="checkbox"
            checked={setAsDefault}
            disabled={submitting}
            onChange={(e) => setSetAsDefault(e.target.checked)}
          />
          <span>设为默认模板（后续自动选中）</span>
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="pl-btn pl-btn-outline"
            style={{ height: 26, fontSize: 11.5 }}
            disabled={submitting}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="pl-btn pl-btn-primary"
            style={{ height: 26, fontSize: 11.5 }}
            disabled={submitting || !pathInput.trim()}
            onClick={() => void handleConfirm()}
          >
            <Check size={12} /> {submitting ? '校验中...' : '保存并选用'}
          </button>
        </div>
      </div>
    </div>
  );
};
