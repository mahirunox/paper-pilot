import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeDocId, loadSettings, TMP_DIR } from './store.js';
import type { ZoteroCollection, ZoteroPaperSummary } from './types.js';

interface ZoteroQueryResult {
  collections: ZoteroCollection[];
  papers: ZoteroPaperSummary[];
  zoteroDir: string;
  available: boolean;
  error?: string;
}

interface CachedZoteroIndex {
  stamp: string;
  collections: ZoteroCollection[];
  papers: Array<
    ZoteroPaperSummary & {
      searchHaystack: string;
    }
  >;
}

let cachedSnapshotStamp = '';
let cachedSnapshotPath = '';
let cachedZoteroIndex: CachedZoteroIndex | null = null;

function computeDbStamp(zoteroDir: string, linkedBaseDir: string): string {
  const dbPath = path.join(zoteroDir, 'zotero.sqlite');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`未找到 Zotero 数据库：${dbPath}`);
  }
  const walPath = `${dbPath}-wal`;
  const dbStat = fs.statSync(dbPath);
  const walStat = fs.existsSync(walPath) ? fs.statSync(walPath) : null;
  return `${dbPath}|${linkedBaseDir}|${dbStat.mtimeMs}:${dbStat.size}|${walStat ? `${walStat.mtimeMs}:${walStat.size}` : 'nowal'}`;
}

/**
 * Safely copy zotero.sqlite (+ -wal / -shm if present) into a private snapshot
 * so we see the latest Zotero writes without locking or touching the live DB.
 */
function ensureSnapshot(zoteroDir: string, stamp: string): string {
  const dbPath = path.join(zoteroDir, 'zotero.sqlite');
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const snapPath = path.join(TMP_DIR, 'zotero-snapshot.sqlite');
  if (stamp === cachedSnapshotStamp && fs.existsSync(snapPath)) {
    return cachedSnapshotPath;
  }

  fs.copyFileSync(dbPath, snapPath);
  for (const suffix of ['-wal', '-shm']) {
    const src = `${dbPath}${suffix}`;
    const dst = `${snapPath}${suffix}`;
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    } else if (fs.existsSync(dst)) {
      fs.rmSync(dst, { force: true });
    }
  }
  cachedSnapshotStamp = stamp;
  cachedSnapshotPath = snapPath;
  return snapPath;
}

interface RawRowSet {
  collections: Array<{ collectionID: number; collectionName: string; parentCollectionID: number | null }>;
  attachments: Array<{
    attachmentItemID: number;
    parentItemID: number | null;
    linkMode: number;
    contentType: string | null;
    rawPath: string | null;
    attachmentKey: string;
    parentKey: string | null;
    dateAdded: string;
  }>;
  fields: Array<{ itemID: number; fieldName: string; value: string }>;
  creators: Array<{ itemID: number; firstName: string | null; lastName: string | null; orderIndex: number }>;
  itemCollections: Array<{ itemID: number; collectionID: number }>;
}

const SQL_COLLECTIONS = `
  SELECT collectionID, collectionName, parentCollectionID
  FROM collections
  WHERE collectionID NOT IN (SELECT collectionID FROM deletedCollections)
  ORDER BY collectionName COLLATE NOCASE
`;

const SQL_ATTACHMENTS = `
  SELECT
    a.itemID AS attachmentItemID,
    a.parentItemID AS parentItemID,
    a.linkMode AS linkMode,
    a.contentType AS contentType,
    a.path AS rawPath,
    ia.key AS attachmentKey,
    ip.key AS parentKey,
    COALESCE(ip.dateAdded, ia.dateAdded) AS dateAdded
  FROM itemAttachments a
  JOIN items ia ON a.itemID = ia.itemID
  LEFT JOIN items ip ON a.parentItemID = ip.itemID
  WHERE (a.contentType = 'application/pdf' OR LOWER(COALESCE(a.path, '')) LIKE '%.pdf')
    AND a.itemID NOT IN (SELECT itemID FROM deletedItems)
    AND (a.parentItemID IS NULL OR a.parentItemID NOT IN (SELECT itemID FROM deletedItems))
  ORDER BY COALESCE(ip.dateAdded, ia.dateAdded) DESC
`;

const SQL_FIELDS = `
  SELECT id.itemID AS itemID, f.fieldName AS fieldName, idv.value AS value
  FROM itemData id
  JOIN fields f ON id.fieldID = f.fieldID
  JOIN itemDataValues idv ON id.valueID = idv.valueID
  WHERE f.fieldName IN ('title', 'date', 'DOI', 'publicationTitle', 'proceedingsTitle', 'bookTitle', 'archive', 'abstractNote')
`;

const SQL_CREATORS = `
  SELECT ic.itemID AS itemID, c.firstName AS firstName, c.lastName AS lastName, ic.orderIndex AS orderIndex
  FROM itemCreators ic
  JOIN creators c ON ic.creatorID = c.creatorID
  ORDER BY ic.itemID, ic.orderIndex
`;

const SQL_ITEM_COLLECTIONS = `
  SELECT itemID, collectionID FROM collectionItems
`;

async function queryViaNodeSqlite(snapPath: string): Promise<RawRowSet> {
  // Dynamic import so older Node runtimes fall back cleanly to Python sqlite3
  const mod = await import('node:sqlite');
  const db = new mod.DatabaseSync(snapPath, { readOnly: true });
  try {
    return {
      collections: db.prepare(SQL_COLLECTIONS).all() as RawRowSet['collections'],
      attachments: db.prepare(SQL_ATTACHMENTS).all() as RawRowSet['attachments'],
      fields: db.prepare(SQL_FIELDS).all() as RawRowSet['fields'],
      creators: db.prepare(SQL_CREATORS).all() as RawRowSet['creators'],
      itemCollections: db.prepare(SQL_ITEM_COLLECTIONS).all() as RawRowSet['itemCollections'],
    };
  } finally {
    db.close();
  }
}

function queryViaPythonSqlite(snapPath: string): RawRowSet {
  const py = `
import json, sqlite3, sys
from urllib.request import pathname2url
conn = sqlite3.connect(f"file:{pathname2url(sys.argv[1])}?mode=ro", uri=True)
conn.row_factory = sqlite3.Row
cur = conn.cursor()
def q(sql):
    return [dict(r) for r in cur.execute(sql).fetchall()]
out = {
    "collections": q(${JSON.stringify(SQL_COLLECTIONS)}),
    "attachments": q(${JSON.stringify(SQL_ATTACHMENTS)}),
    "fields": q(${JSON.stringify(SQL_FIELDS)}),
    "creators": q(${JSON.stringify(SQL_CREATORS)}),
    "itemCollections": q(${JSON.stringify(SQL_ITEM_COLLECTIONS)}),
}
print(json.dumps(out, ensure_ascii=False))
`;
  const candidates: Array<[string, string[]]> =
    process.platform === 'win32'
      ? [
          ['py', ['-3', '-c', py, snapPath]],
          ['python', ['-c', py, snapPath]],
          ['python3', ['-c', py, snapPath]],
        ]
      : [
          ['python3', ['-c', py, snapPath]],
          ['python', ['-c', py, snapPath]],
        ];

  let lastErr: unknown = null;
  for (const [bin, args] of candidates) {
    try {
      const raw = execFileSync(bin, args, {
        encoding: 'utf8',
        maxBuffer: 25 * 1024 * 1024,
      });
      return JSON.parse(raw) as RawRowSet;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('未找到可用的 SQLite 运行时（需要 Node 22+ 或 Python 3）');
}

function expandHome(p: string): string {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return path.resolve(p);
}

function resolveAttachmentPdfPath(
  zoteroDir: string,
  linkedBaseDir: string,
  attachmentKey: string,
  rawPath: string | null,
): string {
  if (!rawPath) {
    // Fallback: look for any PDF inside storage/<key>
    const storageDir = path.join(zoteroDir, 'storage', attachmentKey);
    if (fs.existsSync(storageDir)) {
      const pdf = fs.readdirSync(storageDir).find((f) => f.toLowerCase().endsWith('.pdf'));
      if (pdf) return path.join(storageDir, pdf);
    }
    return '';
  }
  if (rawPath.startsWith('storage:')) {
    const rel = rawPath.slice('storage:'.length);
    const direct = path.join(zoteroDir, 'storage', attachmentKey, rel);
    if (fs.existsSync(direct)) return direct;
    // Sometimes filename encoding differs; scan folder
    const folder = path.join(zoteroDir, 'storage', attachmentKey);
    if (fs.existsSync(folder)) {
      const pdf = fs.readdirSync(folder).find((f) => f.toLowerCase().endsWith('.pdf'));
      if (pdf) return path.join(folder, pdf);
    }
    return direct;
  }
  if (rawPath.startsWith('attachments:')) {
    const rel = rawPath.slice('attachments:'.length);
    if (linkedBaseDir) {
      return path.join(expandHome(linkedBaseDir), rel);
    }
    return rel;
  }
  return expandHome(rawPath);
}

function extractYear(dateStr: string): string {
  const match = dateStr.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : '';
}

export async function queryZoteroLibrary(options?: {
  collectionId?: number;
  query?: string;
  limit?: number;
}): Promise<ZoteroQueryResult> {
  const settings = loadSettings();
  const zoteroDir = expandHome(settings.zotero.dataDir || path.join(os.homedir(), 'Zotero'));
  const linkedBaseDir = settings.zotero.linkedAttachmentBaseDir || '';

  try {
    const stamp = computeDbStamp(zoteroDir, linkedBaseDir);
    let index = cachedZoteroIndex && cachedZoteroIndex.stamp === stamp ? cachedZoteroIndex : null;

    if (!index) {
      const snapPath = ensureSnapshot(zoteroDir, stamp);
      let rows: RawRowSet;
      try {
        rows = await queryViaNodeSqlite(snapPath);
      } catch {
        rows = queryViaPythonSqlite(snapPath);
      }

      const fieldMap = new Map<number, Record<string, string>>();
      for (const f of rows.fields) {
        let bag = fieldMap.get(f.itemID);
        if (!bag) {
          bag = {};
          fieldMap.set(f.itemID, bag);
        }
        bag[f.fieldName] = f.value;
      }

      const creatorMap = new Map<number, string[]>();
      for (const c of rows.creators) {
        let arr = creatorMap.get(c.itemID);
        if (!arr) {
          arr = [];
          creatorMap.set(c.itemID, arr);
        }
        const full = [c.firstName, c.lastName].filter(Boolean).join(' ').trim();
        if (full) arr.push(full);
      }

      const collectionNameMap = new Map<number, string>();
      for (const col of rows.collections) {
        collectionNameMap.set(col.collectionID, col.collectionName);
      }

      const itemColMap = new Map<number, number[]>();
      for (const ic of rows.itemCollections) {
        let arr = itemColMap.get(ic.itemID);
        if (!arr) {
          arr = [];
          itemColMap.set(ic.itemID, arr);
        }
        arr.push(ic.collectionID);
      }

      const countByCol = new Map<number, number>();
      const allPapers: CachedZoteroIndex['papers'] = [];

      for (const att of rows.attachments) {
        const metaId = att.parentItemID ?? att.attachmentItemID;
        const bag = fieldMap.get(metaId) || fieldMap.get(att.attachmentItemID) || {};
        // Defer fs.existsSync / fs.statSync until returning the requested slice so 2,000+ paper libraries stay instant
        const pdfPath = resolveAttachmentPdfPath(zoteroDir, linkedBaseDir, att.attachmentKey, att.rawPath);
        const fileName = pdfPath ? path.basename(pdfPath) : `${att.attachmentKey}.pdf`;
        const title = bag.title || fileName.replace(/\.pdf$/i, '').replace(/\+/g, ' ');
        const authors = creatorMap.get(metaId) || [];
        const year = extractYear(bag.date || '');
        const venue = bag.publicationTitle || bag.proceedingsTitle || bag.bookTitle || bag.archive || '';
        const colIds = [
          ...(itemColMap.get(metaId) || []),
          ...(att.parentItemID ? itemColMap.get(att.attachmentItemID) || [] : []),
        ];
        const uniqueColIds = [...new Set(colIds)];
        for (const cid of uniqueColIds) {
          countByCol.set(cid, (countByCol.get(cid) || 0) + 1);
        }
        const collectionNames = uniqueColIds
          .map((cid) => collectionNameMap.get(cid))
          .filter((v): v is string => Boolean(v));

        allPapers.push({
          docId: computeDocId(`zotero:${att.attachmentKey}`),
          attachmentItemId: att.attachmentItemID,
          parentItemId: att.parentItemID,
          attachmentKey: att.attachmentKey,
          parentKey: att.parentKey || att.attachmentKey,
          title,
          authors,
          year,
          venue,
          doi: bag.DOI || '',
          abstractText: (bag.abstractNote || '').slice(0, 360),
          collectionIds: uniqueColIds,
          collectionNames,
          pdfPath,
          fileName,
          exists: false,
          sizeBytes: 0,
          dateAdded: att.dateAdded || '',
          searchHaystack: `${title}\n${authors.join(' ')}\n${venue}\n${year}\n${fileName}\n${collectionNames.join(' ')}`.toLowerCase(),
        });
      }

      const collections: ZoteroCollection[] = rows.collections.map((c) => ({
        id: c.collectionID,
        name: c.collectionName,
        parentId: c.parentCollectionID,
        paperCount: countByCol.get(c.collectionID) || 0,
      }));

      index = { stamp, collections, papers: allPapers };
      cachedZoteroIndex = index;
    }

    let filtered = index.papers;
    if (options?.collectionId !== undefined) {
      filtered = filtered.filter((p) => p.collectionIds.includes(options.collectionId!));
    }
    if (options?.query && options.query.trim()) {
      const q = options.query.trim().toLowerCase();
      filtered = filtered.filter((p) => p.searchHaystack.includes(q));
    }

    const limit = options?.limit ?? 120;
    const sliced = filtered.slice(0, limit).map(({ searchHaystack: _h, ...p }) => {
      let exists = false;
      let sizeBytes = 0;
      if (p.pdfPath) {
        try {
          const st = fs.statSync(p.pdfPath);
          exists = st.isFile();
          sizeBytes = st.size;
        } catch {
          exists = false;
        }
      }
      return { ...p, exists, sizeBytes };
    });

    return {
      collections: index.collections,
      papers: sliced,
      zoteroDir,
      available: true,
    };
  } catch (err) {
    return {
      collections: [],
      papers: [],
      zoteroDir,
      available: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
