import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Clock,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Search,
  Settings,
  ArrowUp,
  FileText,
} from 'lucide-react';
import { baseName, parentTrail } from '../pathUtils.js';
import type {
  LocalDirEntry,
  PaperMeta,
  PublicSettings,
  ZoteroCollection,
  ZoteroPaperSummary,
} from '../types.js';

export interface InitialZoteroPayload {
  available: boolean;
  collections: ZoteroCollection[];
  papers: ZoteroPaperSummary[];
  error?: string;
}

interface LibraryPanelProps {
  callServer: <T = Record<string, unknown>>(name: string, args?: Record<string, unknown>) => Promise<T>;
  settings: PublicSettings | null;
  recent: PaperMeta[];
  initialZotero?: InitialZoteroPayload | null;
  onOpenZoteroPaper: (paper: ZoteroPaperSummary) => void;
  onOpenLocalPdf: (pdfPath: string) => void;
  onOpenRecent: (meta: PaperMeta) => void;
  onPinFolder: (folderPath: string) => void;
  onOpenSettings: () => void;
  isHome?: boolean;
}

function formatSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const LibraryPanel: React.FC<LibraryPanelProps> = ({
  callServer,
  settings,
  recent,
  initialZotero = null,
  onOpenZoteroPaper,
  onOpenLocalPdf,
  onOpenRecent,
  onPinFolder,
  onOpenSettings,
  isHome = false,
}) => {
  const [tab, setTab] = useState<'zotero' | 'local' | 'recent'>('zotero');

  // Zotero state (hydrated immediately from open_paper_pilot when available to avoid startup waterfall)
  const [zLoading, setZLoading] = useState(false);
  const [zAvailable, setZAvailable] = useState(initialZotero ? Boolean(initialZotero.available) : true);
  const [zError, setZError] = useState(initialZotero?.error || '');
  const [zCollections, setZCollections] = useState<ZoteroCollection[]>(initialZotero?.collections || []);
  const [zPapers, setZPapers] = useState<ZoteroPaperSummary[]>(initialZotero?.papers || []);
  const [zHydrated, setZHydrated] = useState(Boolean(initialZotero));
  const [selectedCol, setSelectedCol] = useState<number | undefined>(undefined);
  const [zQuery, setZQuery] = useState('');

  // Local folder state
  const [localDir, setLocalDir] = useState('');
  const [localParent, setLocalParent] = useState<string | null>(null);
  const [localEntries, setLocalEntries] = useState<LocalDirEntry[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localError, setLocalError] = useState('');
  const [localSearch, setLocalSearch] = useState('');
  const [pathInput, setPathInput] = useState('');

  const fetchZotero = async (colId?: number, query?: string) => {
    setZLoading(true);
    setZError('');
    try {
      const res = await callServer<{
        available: boolean;
        collections: ZoteroCollection[];
        papers: ZoteroPaperSummary[];
        error?: string;
      }>('app_zotero_list', {
        ...(colId !== undefined ? { collectionId: colId } : {}),
        ...(query && query.trim() ? { query: query.trim() } : {}),
        limit: 150,
      });
      setZAvailable(Boolean(res.available));
      setZCollections(res.collections || []);
      setZPapers(res.papers || []);
      if (res.error) setZError(res.error);
    } catch (err) {
      setZAvailable(false);
      setZError(err instanceof Error ? err.message : String(err));
    } finally {
      setZLoading(false);
    }
  };

  const fetchLocal = async (dirPath?: string, searchQuery?: string) => {
    setLocalLoading(true);
    setLocalError('');
    try {
      const res = await callServer<{
        ok: boolean;
        currentDir: string;
        parentDir: string | null;
        entries: LocalDirEntry[];
        error?: string;
      }>('app_local_browse', {
        ...(dirPath ? { dirPath } : {}),
        ...(searchQuery && searchQuery.trim() ? { searchQuery: searchQuery.trim() } : {}),
      });
      if (res.error) {
        setLocalError(res.error);
      } else {
        setLocalDir(res.currentDir || '');
        setPathInput(res.currentDir || '');
        setLocalParent(res.parentDir ?? null);
        setLocalEntries(res.entries || []);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalLoading(false);
    }
  };

  useEffect(() => {
    if (initialZotero && !zHydrated) {
      setZAvailable(Boolean(initialZotero.available));
      setZCollections(initialZotero.collections || []);
      setZPapers(initialZotero.papers || []);
      setZError(initialZotero.error || '');
      setZHydrated(true);
    }
  }, [initialZotero, zHydrated]);

  useEffect(() => {
    if (tab === 'zotero') {
      // Skip redundant initial RPC when open_paper_pilot already pre-populated the default view
      if (zHydrated && selectedCol === undefined && !zQuery.trim() && zPapers.length > 0) {
        return;
      }
      fetchZotero(selectedCol, zQuery);
    }
  }, [tab, selectedCol]);

  useEffect(() => {
    if (tab === 'local' && !localDir) {
      const startDir = settings?.localFolders?.[0] || '';
      fetchLocal(startDir);
    }
  }, [tab]);

  const handleZoteroSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchZotero(selectedCol, zQuery);
  };

  const handleLocalPathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pathInput.trim();
    if (!cleaned) return;
    if (cleaned.toLowerCase().endsWith('.pdf')) {
      onOpenLocalPdf(cleaned);
    } else {
      setLocalSearch('');
      fetchLocal(cleaned);
    }
  };

  const handleLocalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchLocal(localDir, localSearch);
  };

  return (
    <div className={isHome ? 'pl-home' : 'pl-drawer-body'}>
      {isHome && (
        <div className="pl-home-header">
          <div>
            <h1 className="pl-home-title">Paper Pilot</h1>
            <p className="pl-home-sub">
              从 Zotero 书库或本地目录打开英文文献，边读边划词翻译、向左侧 Agent 提问、整理 Obsidian 笔记
            </p>
          </div>
          <button className="pl-btn pl-btn-outline" onClick={onOpenSettings}>
            <Settings size={14} /> 设置
          </button>
        </div>
      )}

      <div className="pl-tabs">
        <button
          className={`pl-tab ${tab === 'zotero' ? 'pl-tab-active' : ''}`}
          onClick={() => setTab('zotero')}
        >
          <BookOpen size={13} /> Zotero 书库
        </button>
        <button
          className={`pl-tab ${tab === 'local' ? 'pl-tab-active' : ''}`}
          onClick={() => setTab('local')}
        >
          <FolderOpen size={13} /> 本地文件夹
        </button>
        <button
          className={`pl-tab ${tab === 'recent' ? 'pl-tab-active' : ''}`}
          onClick={() => setTab('recent')}
        >
          <Clock size={13} /> 最近 ({recent.length})
        </button>
      </div>

      {tab === 'zotero' && (
        <>
          <form onSubmit={handleZoteroSearchSubmit} style={{ display: 'flex', gap: 6 }}>
            <input
              className="pl-input"
              placeholder="搜索 Zotero 论文标题、作者、期刊或年份..."
              value={zQuery}
              onChange={(e) => setZQuery(e.target.value)}
            />
            <button type="submit" className="pl-btn pl-btn-primary">
              <Search size={13} />
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-outline pl-btn-icon"
              title="刷新 Zotero 书库"
              onClick={() => fetchZotero(selectedCol, zQuery)}
            >
              <RefreshCw size={13} />
            </button>
          </form>

          {zCollections.length > 0 && (
            <div className="pl-chips">
              <button
                className="pl-chip"
                style={
                  selectedCol === undefined
                    ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                    : undefined
                }
                onClick={() => setSelectedCol(undefined)}
              >
                全部 PDF
              </button>
              {zCollections.map((col) => (
                <button
                  key={col.id}
                  className="pl-chip"
                  style={
                    selectedCol === col.id
                      ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                      : undefined
                  }
                  onClick={() => setSelectedCol(col.id)}
                >
                  {col.name} ({col.paperCount})
                </button>
              ))}
            </div>
          )}

          {!zAvailable && (
            <div className="pl-error-banner">
              <div>{zError || '未检测到本地 Zotero 数据库。'}</div>
              <div style={{ marginTop: 6 }}>
                <button className="pl-btn pl-btn-outline" onClick={onOpenSettings}>
                  <Settings size={12} /> 配置 Zotero 数据目录
                </button>
              </div>
            </div>
          )}

          {zLoading ? (
            <div className="pl-empty">正在读取 Zotero 书库...</div>
          ) : zPapers.length === 0 && zAvailable ? (
            <div className="pl-empty">未找到匹配的 PDF 文献。可尝试清空搜索词，或切换到「本地文件夹」。</div>
          ) : (
            <div className="pl-list">
              {zPapers.map((p) => (
                <button
                  key={p.docId}
                  className="pl-paper-row"
                  disabled={!p.exists}
                  onClick={() => onOpenZoteroPaper(p)}
                >
                  <div className="pl-paper-row-title">{p.title}</div>
                  <div className="pl-paper-row-meta">
                    {p.authors.length > 0 && (
                      <span>
                        {p.authors.slice(0, 3).join(', ')}
                        {p.authors.length > 3 ? ' et al.' : ''}
                      </span>
                    )}
                    {p.year && <span>{p.year}</span>}
                    {p.venue && <span>{p.venue}</span>}
                    {p.sizeBytes > 0 && <span>{formatSize(p.sizeBytes)}</span>}
                    {!p.exists && <span style={{ color: 'var(--danger)' }}>本地 PDF 缺失</span>}
                  </div>
                  {p.collectionNames.length > 0 && (
                    <div className="pl-chips" style={{ marginTop: 2 }}>
                      {p.collectionNames.map((cn) => (
                        <span key={cn} className="pl-tag">
                          {cn}
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'local' && (
        <>
          {settings && settings.localFolders.length > 0 && (
            <div className="pl-chips">
              {settings.localFolders.map((folder) => {
                const label = baseName(folder);
                return (
                  <button
                    key={folder}
                    className="pl-chip"
                    title={folder}
                    style={
                      localDir === folder
                        ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                        : undefined
                    }
                    onClick={() => {
                      setLocalSearch('');
                      fetchLocal(folder);
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          <form onSubmit={handleLocalPathSubmit} style={{ display: 'flex', gap: 5 }}>
            <input
              className="pl-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              placeholder="输入本地文件夹路径或直接粘贴 .pdf 路径..."
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
            />
            <button type="submit" className="pl-btn pl-btn-outline">
              前往
            </button>
          </form>

          <form onSubmit={handleLocalSearchSubmit} style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className="pl-btn pl-btn-outline pl-btn-icon"
              disabled={!localParent}
              title="返回上级目录"
              onClick={() => {
                if (localParent) {
                  setLocalSearch('');
                  fetchLocal(localParent);
                }
              }}
            >
              <ArrowUp size={13} />
            </button>
            <input
              className="pl-input"
              placeholder="在当前目录下递归搜索 PDF..."
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
            />
            <button type="submit" className="pl-btn pl-btn-primary">
              <Search size={13} />
            </button>
            {localDir && (
              <button
                type="button"
                className="pl-btn pl-btn-outline pl-btn-icon"
                title="收藏当前文件夹到快捷入口"
                onClick={() => onPinFolder(localDir)}
              >
                <FolderPlus size={13} />
              </button>
            )}
          </form>

          {localError && <div className="pl-error-banner">{localError}</div>}

          {localLoading ? (
            <div className="pl-empty">正在读取目录...</div>
          ) : localEntries.length === 0 ? (
            <div className="pl-empty">当前目录没有子文件夹或 PDF 文件。</div>
          ) : (
            <div className="pl-list">
              {localEntries.map((entry) => (
                <button
                  key={entry.path}
                  className="pl-paper-row"
                  onClick={() => {
                    if (entry.isDir) {
                      setLocalSearch('');
                      fetchLocal(entry.path);
                    } else {
                      onOpenLocalPdf(entry.path);
                    }
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    {entry.isDir ? (
                      <Folder size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    ) : (
                      <FileText size={14} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                    )}
                    <span className="pl-paper-row-title" style={{ fontWeight: entry.isDir ? 500 : 600 }}>
                      {entry.name}
                    </span>
                  </div>
                  {!entry.isDir && (
                    <div className="pl-paper-row-meta">
                      <span>{formatSize(entry.sizeBytes)}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                        {parentTrail(entry.path, 2)}
                      </span>
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'recent' && (
        <div className="pl-list">
          {recent.length === 0 ? (
            <div className="pl-empty">还没有阅读记录，先从 Zotero 或本地文件夹打开一篇论文吧。</div>
          ) : (
            recent.map((item) => (
              <button
                key={item.docId}
                className="pl-paper-row"
                onClick={() => onOpenRecent(item)}
              >
                <div className="pl-paper-row-title">{item.title}</div>
                <div className="pl-paper-row-meta">
                  <span className="pl-tag">{item.source === 'zotero' ? 'Zotero' : '本地'}</span>
                  {item.year && <span>{item.year}</span>}
                  {item.venue && <span>{item.venue}</span>}
                  <span>{item.fileName}</span>
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};
