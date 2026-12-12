import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expandUserPath } from './library.js';
import { loadPaperRecord, loadSettings, savePaperRecord } from './store.js';
import type { AnnotationItem, PaperRecord, QaItem } from './types.js';

const COLOR_LABEL: Record<string, string> = {
  yellow: '重点',
  blue: '方法/推导',
  green: '结论/实验',
  rose: '疑问/局限',
};

const MANAGED_START = '<!-- paper-pilot:managed:start -->';
const MANAGED_END = '<!-- paper-pilot:managed:end -->';
const FRONTMATTER = /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const DOC_ID_FIELD = /^(?:doc_id|"doc_id"|'doc_id')[ \t]*:[^\r\n]*(?:\r?\n|$)/gm;
const STANDARD_HEADINGS = new Set(['核心摘要', '高亮批注与中英对照', '阅读问答精选']);

function readDocId(markdown: string): string | undefined {
  const fields = markdown.match(FRONTMATTER)?.[1].match(DOC_ID_FIELD);
  if (fields?.length !== 1) return undefined;
  const value = fields[0].slice(fields[0].indexOf(':') + 1).trim();
  const match = value.match(/^(?:"([^"]+)"|'([^']+)'|([^\s#]+))(?:[ \t]+#.*)?$/);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function splitManagedBody(body: string): { before: string; managed: string; after: string } | undefined {
  const start = /^<!-- paper-pilot:managed:start -->[ \t]*\r?$/m.exec(body);
  if (!start) return undefined;
  const remainder = body.slice(start.index + start[0].length);
  const end = /^<!-- paper-pilot:managed:end -->[ \t]*\r?$/m.exec(remainder);
  if (!end) return undefined;
  return {
    before: body.slice(0, start.index),
    managed: remainder.slice(0, end.index),
    after: remainder.slice(end.index + end[0].length),
  };
}

function trailingLegacySections(body: string): string {
  let fence = '';
  let custom: string[] = [];
  for (const line of body.split(/(?<=\n)/)) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fenceMatch) {
      const [, marker, rest] = fenceMatch;
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !rest.trim()) fence = '';
    }
    const heading = !fence && /^ {0,3}##[ \t]+(.+?)\s*$/.exec(line);
    if (heading && STANDARD_HEADINGS.has(heading[1].replace(/[ \t]+#+$/, ''))) {
      custom = [];
    } else if (heading || custom.length) {
      custom.push(line);
    }
  }
  return custom.join('');
}

function joinNoteSections(...sections: string[]): string {
  return sections
    .map((section) => section.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd())
    .filter(Boolean)
    .join('\n\n') + '\n';
}

function prepareObsidianMarkdown(markdown: string, docId: string, existing?: string): {
  content: string;
  preservedUserContent: boolean;
} {
  const frontmatter = markdown.match(FRONTMATTER);
  const fields = (frontmatter?.[1] ?? '').replace(DOC_ID_FIELD, '').trimEnd();
  const header = ['---', fields, `doc_id: ${escapeYaml(docId)}`, '---'].filter(Boolean).join('\n');
  const body = frontmatter ? markdown.slice(frontmatter[0].length) : markdown;
  const incoming = splitManagedBody(body);
  const existingBody = existing?.replace(FRONTMATTER, '');
  const previous = existingBody === undefined ? undefined : splitManagedBody(existingBody);
  const keptBefore = previous?.before ?? '';
  const keptAfter = previous?.after ?? (existingBody === undefined ? '' : trailingLegacySections(existingBody));
  const content = joinNoteSections(
    header,
    keptBefore,
    incoming?.before ?? '',
    MANAGED_START,
    incoming?.managed ?? body,
    MANAGED_END,
    incoming?.after ?? '',
    keptAfter,
  );
  return { content, preservedUserContent: Boolean(keptBefore.trim() || keptAfter.trim()) };
}

function sanitizeFileName(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
}

function escapeYaml(val: string): string {
  const cleaned = val.replace(/\r?\n/g, ' ').trim();
  if (!cleaned) return '""';
  if (/[:#[\]{},&*!|>'"%@`]/.test(cleaned)) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

export function buildDefaultNoteFileName(record: PaperRecord): string {
  const year = record.meta.year ? `${record.meta.year} - ` : '';
  const base = sanitizeFileName(record.meta.title || record.meta.fileName.replace(/\.pdf$/i, ''));
  return `${year}${base || record.meta.docId}.md`;
}

export function renderObsidianMarkdown(
  record: PaperRecord,
  options?: {
    summaryMarkdown?: string;
    includeUnmarkedQa?: boolean;
  },
): string {
  const { meta, annotations, qa } = record;
  const nowDate = new Date().toISOString().slice(0, 10);
  const summaryText = (options?.summaryMarkdown ?? record.summaryDraft ?? '').trim();

  const lines: string[] = ['---'];
  lines.push(`title: ${escapeYaml(meta.title)}`);
  if (meta.authors.length > 0) {
    lines.push('authors:');
    for (const a of meta.authors) {
      lines.push(`  - ${escapeYaml(a)}`);
    }
  }
  if (meta.year) lines.push(`year: ${meta.year}`);
  if (meta.venue) lines.push(`venue: ${escapeYaml(meta.venue)}`);
  if (meta.doi) lines.push(`doi: ${escapeYaml(meta.doi)}`);
  lines.push(`source: ${meta.source}`);
  if (meta.zoteroKey) lines.push(`zotero_key: ${escapeYaml(meta.zoteroKey)}`);
  if (meta.pdfPath) lines.push(`pdf_path: ${escapeYaml(meta.pdfPath)}`);
  lines.push(`doc_id: ${meta.docId}`);
  lines.push('tags:');
  lines.push('  - paper-note');
  if (meta.collectionNames) {
    for (const col of meta.collectionNames) {
      const slug = col.trim().replace(/\s+/g, '-');
      if (slug) lines.push(`  - ${escapeYaml(slug)}`);
    }
  }
  lines.push(`updated: ${nowDate}`);
  lines.push('---', '', MANAGED_START, '');

  lines.push(`# ${meta.title}`, '');

  const metaBits: string[] = [];
  if (meta.authors.length > 0) metaBits.push(`**作者**：${meta.authors.join(', ')}`);
  if (meta.year || meta.venue) {
    metaBits.push(`**出处**：${[meta.venue, meta.year].filter(Boolean).join(' · ')}`);
  }
  if (meta.doi) metaBits.push(`**DOI**：\`${meta.doi}\``);
  if (meta.pdfPath) metaBits.push(`**原文 PDF**：[${meta.fileName}](${pathToFileURL(meta.pdfPath).href})`);
  if (metaBits.length > 0) {
    lines.push(metaBits.join('  \n'), '');
  }

  // 1. Core Summary (at the very top)
  lines.push('## 核心摘要', '');
  if (summaryText) {
    lines.push(summaryText, '');
  } else {
    lines.push(
      '> [!tip] 待生成核心摘要',
      '> 可在 Paper Pilot 中点击「✨ AI 整理并写入 Obsidian」，自动结合全文、高亮批注与划词问答生成本节核心摘要。',
      '',
    );
  }

  // 2. Bilingual Highlights & Annotations
  lines.push('## 高亮批注与中英对照', '');
  if (annotations.length === 0) {
    lines.push('_暂无高亮批注。_', '');
  } else {
    const sorted = [...annotations].sort(
      (a: AnnotationItem, b: AnnotationItem) => a.page - b.page || a.createdAt.localeCompare(b.createdAt),
    );
    sorted.forEach((ann, idx) => {
      const tag = COLOR_LABEL[ann.color] || '重点';
      lines.push(`### ${idx + 1}. p.${ann.page} · ${tag}`, '');
      lines.push(`> [!quote] 原文 (p.${ann.page})`);
      lines.push(formatBlockquote(ann.selectedText), '');
      if (ann.translation) {
        lines.push(`**中文对照**：${ann.translation}`, '');
      }
      if (ann.note) {
        lines.push(`**我的批注**：${ann.note}`, '');
      }
    });
  }

  // 3. Meaningful Q&A from Reading
  const selectedQa = qa.filter((item: QaItem) => options?.includeUnmarkedQa || item.meaningful);
  if (selectedQa.length > 0) {
    lines.push('## 阅读问答精选', '');
    selectedQa.forEach((item, idx) => {
      const kind = item.kind || (item.snipPath ? 'snip' : item.selectedText ? 'selection' : 'general');
      const isWholePaper = kind === 'general' && item.scope !== 'page';
      const defaultHeading = isWholePaper ? '全文提问' : kind === 'general' ? '页面提问' : '划词提问';
      const locationTag = isWholePaper ? '全文' : `p.${item.page}`;
      lines.push(`### Q${idx + 1}. ${item.question || defaultHeading} (${locationTag})`, '');
      if (item.selectedText) {
        lines.push(`> [!abstract] 对应原文 (p.${item.page})`);
        lines.push(formatBlockquote(item.selectedText), '');
      }
      if (item.snipPath) {
        lines.push(`> 原文截图：[公式/图表截图 (p.${item.page})](${pathToFileURL(item.snipPath).href})`, '');
      }
      if (item.answer) {
        lines.push(item.answer, '');
      } else {
        lines.push('_（待在 AI 整理时补全对话中的核心解答）_', '');
      }
    });
  }

  lines.push(MANAGED_END);
  return lines.join('\n') + '\n';
}

export function resolveObsidianOutputPath(
  record: PaperRecord,
  overrideTargetDir?: string,
  overrideFileName?: string,
): string {
  const settings = loadSettings();
  let targetDir = overrideTargetDir?.trim() || '';
  if (!targetDir) {
    if (!settings.obsidian.vaultDir?.trim()) {
      throw new Error('尚未配置 Obsidian Vault 路径。请先在 Paper Pilot 设置中填写 Obsidian 目录，或直接传入目标路径。');
    }
    const vault = expandUserPath(settings.obsidian.vaultDir);
    const sub = (settings.obsidian.notesSubdir || '').trim();
    targetDir = sub ? path.join(vault, sub) : vault;
  } else {
    targetDir = expandUserPath(targetDir);
  }
  const fileName = sanitizeFileName(overrideFileName || buildDefaultNoteFileName(record));
  const finalName = fileName.toLowerCase().endsWith('.md') ? fileName : `${fileName}.md`;
  return path.join(targetDir, finalName);
}

export function writeObsidianNote(params: {
  docId: string;
  markdownContent?: string;
  summaryMarkdown?: string;
  targetDir?: string;
  fileName?: string;
  overwrite?: boolean;
}): { outputPath: string; bytesWritten: number; deduplicated?: boolean; preservedUserContent?: boolean } {
  const record = loadPaperRecord(params.docId);
  if (!record) {
    throw new Error(`未找到论文记录：${params.docId}`);
  }
  if (params.summaryMarkdown !== undefined) {
    record.summaryDraft = params.summaryMarkdown;
  }
  const requestedPath = resolveObsidianOutputPath(record, params.targetDir, params.fileName);
  const { dir, name, ext } = path.parse(requestedPath);
  fs.mkdirSync(dir || '.', { recursive: true });
  const markdown = params.markdownContent?.trim() ? params.markdownContent : renderObsidianMarkdown(record);
  let { content, preservedUserContent } = prepareObsidianMarkdown(markdown, record.meta.docId);
  let outputPath = requestedPath;
  if (params.overwrite === true) {
    fs.writeFileSync(outputPath, content, 'utf8');
  } else {
    const suffix = record.meta.docId.slice(0, 8);
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1) {
        const disambiguator = attempt === 2 ? suffix : `${suffix}-${attempt - 1}`;
        outputPath = path.join(dir, `${name} (${disambiguator})${ext}`);
      }
      try {
        fs.writeFileSync(outputPath, content, { encoding: 'utf8', flag: 'wx' });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      let existing: string;
      try {
        existing = fs.readFileSync(outputPath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      if (readDocId(existing) !== record.meta.docId) continue;
      ({ content, preservedUserContent } = prepareObsidianMarkdown(markdown, record.meta.docId, existing));
      fs.writeFileSync(outputPath, content, 'utf8');
      break;
    }
  }
  record.lastObsidianPath = outputPath;
  savePaperRecord(record);
  return {
    outputPath,
    bytesWritten: Buffer.byteLength(content, 'utf8'),
    ...(outputPath !== requestedPath && { deduplicated: true }),
    ...(preservedUserContent && { preservedUserContent: true }),
  };
}
