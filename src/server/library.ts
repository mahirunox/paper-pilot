import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeDocId, loadPaperRecord, upsertPaperMeta } from './store.js';
import type { LocalDirEntry, PaperMeta, PaperRecord } from './types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.obsidian',
  '.trash',
  '.Trash',
  'Library',
  '.venv',
  '__pycache__',
  'dist',
  'build',
]);

export function expandUserPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return os.homedir();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function browseLocalDirectory(dirPath?: string): {
  currentDir: string;
  parentDir: string | null;
  entries: LocalDirEntry[];
} {
  const target = expandUserPath(dirPath || path.join(os.homedir(), 'Documents'));
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    throw new Error(`目录不存在或不可访问：${target}`);
  }

  const entries: LocalDirEntry[] = [];
  for (const dirent of fs.readdirSync(target, { withFileTypes: true })) {
    if (dirent.name.startsWith('.')) continue;
    const fullPath = path.join(target, dirent.name);
    if (dirent.isDirectory()) {
      if (IGNORED_DIRS.has(dirent.name)) continue;
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs;
      } catch {
        continue;
      }
      entries.push({
        name: dirent.name,
        path: fullPath,
        isDir: true,
        sizeBytes: 0,
        mtimeMs,
      });
    } else if (dirent.isFile() && dirent.name.toLowerCase().endsWith('.pdf')) {
      try {
        const stat = fs.statSync(fullPath);
        entries.push({
          name: dirent.name,
          path: fullPath,
          isDir: false,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        continue;
      }
    }
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const parent = path.dirname(target);
  return {
    currentDir: target,
    parentDir: parent !== target ? parent : null,
    entries,
  };
}

export function searchLocalPdfs(
  rootDir: string,
  query = '',
  maxResults = 80,
  maxDepth = 5,
): LocalDirEntry[] {
  const root = expandUserPath(rootDir);
  if (!fs.existsSync(root)) return [];
  const q = query.trim().toLowerCase();
  const hits: LocalDirEntry[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || hits.length >= maxResults) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of items) {
      if (hits.length >= maxResults) break;
      if (d.name.startsWith('.')) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue;
        walk(full, depth + 1);
      } else if (d.isFile() && d.name.toLowerCase().endsWith('.pdf')) {
        if (!q || d.name.toLowerCase().includes(q) || full.toLowerCase().includes(q)) {
          try {
            const st = fs.statSync(full);
            hits.push({
              name: d.name,
              path: full,
              isDir: false,
              sizeBytes: st.size,
              mtimeMs: st.mtimeMs,
            });
          } catch {
            // Skip unreadable
          }
        }
      }
    }
  };

  walk(root, 0);
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits;
}

export function openLocalPdf(filePath: string, overrides?: Partial<PaperMeta>): PaperRecord {
  const resolved = expandUserPath(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`PDF 文件不存在：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`路径不是文件：${resolved}`);
  }
  const fileName = path.basename(resolved);
  const docId = overrides?.docId || computeDocId(`local:${resolved}`);
  const meta: PaperMeta = {
    docId,
    source: overrides?.source || 'local',
    title: overrides?.title || fileName.replace(/\.pdf$/i, '').replace(/[_+]+/g, ' '),
    authors: overrides?.authors || [],
    year: overrides?.year || '',
    venue: overrides?.venue || '',
    doi: overrides?.doi || '',
    abstractText: overrides?.abstractText || '',
    zoteroKey: overrides?.zoteroKey,
    zoteroItemId: overrides?.zoteroItemId,
    collectionNames: overrides?.collectionNames,
    pdfPath: resolved,
    fileName,
    sizeBytes: stat.size,
    lastOpenedAt: new Date().toISOString(),
  };
  return upsertPaperMeta(meta);
}

export function readPdfChunkByDocId(
  docId: string,
  offset: number,
  length: number,
): {
  docId: string;
  offset: number;
  bytesRead: number;
  totalBytes: number;
  done: boolean;
  base64: string;
} {
  const record = loadPaperRecord(docId);
  if (!record || !record.meta.pdfPath) {
    throw new Error(`未找到已打开的文档：${docId}`);
  }
  const pdfPath = record.meta.pdfPath;
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`PDF 文件已移动或不存在：${pdfPath}`);
  }
  const stat = fs.statSync(pdfPath);
  const totalBytes = stat.size;
  const safeOffset = Math.max(0, Math.min(offset, totalBytes));
  const safeLen = Math.max(1, Math.min(length, 512 * 1024, totalBytes - safeOffset));

  if (safeOffset >= totalBytes || safeLen <= 0) {
    return {
      docId,
      offset: safeOffset,
      bytesRead: 0,
      totalBytes,
      done: true,
      base64: '',
    };
  }

  const fd = fs.openSync(pdfPath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(safeLen);
    const bytesRead = fs.readSync(fd, buffer, 0, safeLen, safeOffset);
    return {
      docId,
      offset: safeOffset,
      bytesRead,
      totalBytes,
      done: safeOffset + bytesRead >= totalBytes,
      base64: buffer.subarray(0, bytesRead).toString('base64'),
    };
  } finally {
    fs.closeSync(fd);
  }
}
