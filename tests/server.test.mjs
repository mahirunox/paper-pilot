import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'dist', 'server.mjs');
const PAGE_TEXT = [
  'Sequential actuator placement reduces assembly deformation.',
  'Discount factors balance immediate and future rewards.',
];

function makeTwoPagePdf(pageText = PAGE_TEXT) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pageText.map((text) => {
      const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET\n`;
      return `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`;
    }),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

class McpStdioClient {
  constructor(env = {}) {
    this.proc = spawn(process.execPath, [SERVER_PATH], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
          } else {
            resolve(msg.result);
          }
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (stderr: ${this.stderr})`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(payload);
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async callTool(name, args) {
    const result = await this.request('tools/call', { name, arguments: args });
    assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
    return result.structuredContent;
  }

  async close() {
    try {
      this.proc.stdin.end();
    } catch {
      // ignore
    }
    this.proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 80));
  }
}

test('Paper Pilot bundled MCP server end-to-end lifecycle', async () => {
  assert.ok(fs.existsSync(SERVER_PATH), `dist/server.mjs must exist at ${SERVER_PATH}`);
  const htmlPath = path.join(ROOT, 'dist', 'index.html');
  assert.ok(fs.existsSync(htmlPath), `dist/index.html must exist at ${htmlPath}`);
  const htmlSize = fs.statSync(htmlPath).size;
  assert.ok(htmlSize > 10_000 && htmlSize < 10 * 1024 * 1024, `UI bundle size should be under 10 MiB (got ${htmlSize})`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-pilot-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  const vaultDir = path.join(tmpRoot, 'vault');
  const pdfDir = path.join(tmpRoot, 'pdfs');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(pdfDir, { recursive: true });
  const samplePdf = path.join(pdfDir, 'Sample_RL_Paper_2026.pdf');
  const samplePdfBytes = makeTwoPagePdf();
  fs.writeFileSync(samplePdf, samplePdfBytes);

  const client = new McpStdioClient({ HOME: tmpRoot, USERPROFILE: tmpRoot, PAPER_PILOT_DATA_DIR: dataDir });
  try {
    // 1. Initialize
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': {},
        },
      },
      clientInfo: { name: 'paper-pilot-test', version: '0.2.0' },
    });
    assert.equal(init.serverInfo.name, 'paper-pilot');
    assert.equal(init.serverInfo.version, '0.2.0');
    client.notify('notifications/initialized', {});

    // 2. Verify tools & Antigravity entrypoints metadata
    const toolsRes = await client.request('tools/list', {});
    const toolMap = new Map(toolsRes.tools.map((t) => [t.name, t]));
    assert.ok(toolMap.has('open_paper_pilot'));
    assert.ok(toolMap.has('view_pdf_file'));
    assert.ok(toolMap.has('get_paper_reading_bundle'));
    assert.ok(toolMap.has('record_qa_answer'));
    assert.ok(toolMap.has('save_obsidian_note'));
    assert.ok(toolMap.has('app_bootstrap'));

    const openTool = toolMap.get('open_paper_pilot');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://paper-pilot/app.html');
    const eps = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.deepEqual(
      eps,
      [{ type: 'aux_pane', title: 'Paper Pilot' }, { type: 'global', title: 'Paper Pilot' }],
    );
    // Codex rejects extra fields (including title) in its strict entrypoint schema.
    assert.deepEqual(openTool._meta?.['openai/ui']?.entrypoints, [
      { type: 'thread' },
      { type: 'global' },
    ]);

    const fileTool = toolMap.get('view_pdf_file');
    assert.deepEqual(fileTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'file', title: 'Paper Pilot', extensions: ['.pdf'] },
    ]);
    assert.deepEqual(fileTool._meta?.['openai/ui']?.entrypoints, [
      { type: 'file', extensions: ['.pdf'] },
    ]);

    // 3. Verify UI HTML resource MIME & content
    const resRead = await client.request('resources/read', { uri: 'ui://paper-pilot/app.html' });
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('<!doctype html>') || resRead.contents[0].text.includes('<!DOCTYPE html>'));

    // 4. Settings: legacy templateWorkspace migration, template browser, multi-template presets & API key stripping
    const tplRoot = path.join(tmpRoot, 'ppt-templates');
    const schoolPptx = path.join(tplRoot, 'School_Seminar_Template.pptx');
    const labWorkspace = path.join(tplRoot, 'Lab_Deck_Workspace');
    fs.mkdirSync(path.join(labWorkspace, 'templates'), { recursive: true });
    fs.writeFileSync(schoolPptx, Buffer.from('PK\x03\x04dummy-pptx'));
    fs.writeFileSync(path.join(tplRoot, 'ignore.txt'), 'not a ppt template');

    const tplBrowse = await client.callTool('app_browse_templates', { dirPath: tplRoot });
    assert.equal(tplBrowse.entries.length, 2);
    assert.equal(tplBrowse.entries[0].name, 'Lab_Deck_Workspace');
    assert.equal(tplBrowse.entries[0].isTemplateWorkspace, true);
    assert.equal(tplBrowse.entries[1].name, 'School_Seminar_Template.pptx');
    assert.equal(tplBrowse.entries[1].isDir, false);

    const inspectedPptx = await client.callTool('app_browse_templates', { inspectPath: schoolPptx });
    assert.equal(inspectedPptx.inspected.exists, true);
    assert.equal(inspectedPptx.inspected.kind, 'pptx');
    assert.equal(inspectedPptx.inspected.suggestedName, 'School_Seminar_Template');

    const inspectedWs = await client.callTool('app_browse_templates', { inspectPath: labWorkspace });
    assert.equal(inspectedWs.inspected.exists, true);
    assert.equal(inspectedWs.inspected.kind, 'workspace');
    assert.equal(inspectedWs.inspected.isTemplateWorkspace, true);

    const legacyMigrated = await client.callTool('app_save_settings', {
      translator: { provider: 'deepseek', apiKey: 'sk-secret-test-key' },
      obsidian: { vaultDir, notesSubdir: 'Paper Notes' },
      presentation: {
        skillMode: 'ppt-master',
        defaultMode: 'quick',
        defaultSlideRange: '8-10',
        templateWorkspace: labWorkspace,
      },
    });
    assert.equal(legacyMigrated.settings.presentation.templates.length, 1);
    assert.equal(legacyMigrated.settings.presentation.defaultTemplateId, 'tpl_legacy_workspace');

    const savedSettings = await client.request('tools/call', {
      name: 'app_save_settings',
      arguments: {
        presentation: {
          defaultPptxStrategy: 'fill_native',
          templates: [
            { id: 'tpl_school', name: '学校组会模板', path: schoolPptx, kind: 'pptx' },
            { id: 'tpl_lab', name: '课题组工作区', path: labWorkspace, kind: 'workspace' },
          ],
          defaultTemplateId: 'tpl_school',
        },
      },
    });
    assert.equal(savedSettings.structuredContent.settings.translator.hasApiKey, true);
    assert.equal('apiKey' in savedSettings.structuredContent.settings.translator, false);
    assert.equal(savedSettings.structuredContent.settings.presentation.skillMode, 'ppt-master');
    assert.equal(savedSettings.structuredContent.settings.presentation.defaultMode, 'quick');
    assert.equal(savedSettings.structuredContent.settings.presentation.defaultSlideRange, '8-10');
    assert.equal(savedSettings.structuredContent.settings.presentation.templates.length, 2);
    assert.equal(savedSettings.structuredContent.settings.presentation.defaultTemplateId, 'tpl_school');

    // 5. Local browse + open paper + chunk read
    const browse = await client.request('tools/call', {
      name: 'app_local_browse',
      arguments: { dirPath: pdfDir },
    });
    assert.equal(browse.structuredContent.entries.length, 1);
    assert.equal(browse.structuredContent.entries[0].name, 'Sample_RL_Paper_2026.pdf');

    const opened = await client.request('tools/call', {
      name: 'app_open_paper',
      arguments: { pdfPath: samplePdf, source: 'local', title: 'Sample RL Paper', year: '2026' },
    });
    const docId = opened.structuredContent.record.meta.docId;
    assert.ok(docId);

    const chunks = [];
    let offset = 0;
    let done = false;
    while (!done) {
      const chunk = await client.callTool('app_read_pdf_chunk', { docId, offset, length: 256 });
      assert.equal(chunk.offset, offset);
      assert.equal(chunk.totalBytes, samplePdfBytes.length);
      const bytes = Buffer.from(chunk.base64, 'base64');
      assert.equal(bytes.length, chunk.bytesRead);
      assert.ok(chunk.bytesRead > 0);
      chunks.push(bytes);
      offset += chunk.bytesRead;
      done = chunk.done;
    }
    const pdfBytes = Buffer.concat(chunks);
    assert.deepEqual(pdfBytes, samplePdfBytes);
    // The Node build uses PDF.js's in-process worker.
    const loadingTask = getDocument({
      data: new Uint8Array(pdfBytes),
      standardFontDataUrl: path.join(ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep,
      stopAtErrors: true,
    });
    try {
      const pdf = await loadingTask.promise;
      assert.equal(pdf.numPages, 2);
      for (const [index, expected] of PAGE_TEXT.entries()) {
        const page = await pdf.getPage(index + 1);
        const text = await page.getTextContent();
        assert.equal(text.items.map((item) => item.str).join(''), expected);
      }
    } finally {
      await loadingTask.destroy();
    }

    // 6. Annotations + Q&A + Agent answer sync
    const ann = await client.request('tools/call', {
      name: 'app_add_annotation',
      arguments: {
        docId,
        page: 2,
        color: 'blue',
        selectedText: 'Sequential actuator placement reduces assembly deformation.',
        translation: '序列执行器布置能够降低装配变形。',
        note: '与我们的核心设定一致',
        rects: [{ x: 0.1, y: 0.2, w: 0.6, h: 0.03 }],
      },
    });
    assert.ok(ann.structuredContent.item.id);

    const qa = await client.request('tools/call', {
      name: 'app_add_qa',
      arguments: {
        docId,
        page: 2,
        selectedText: 'J(theta) = E[sum gamma^t r_t]',
        question: '这里折扣因子 gamma 为什么取 0.99？',
        meaningful: true,
      },
    });
    const qaId = qa.structuredContent.item.id;

    const synced = await client.request('tools/call', {
      name: 'record_qa_answer',
      arguments: {
        docId,
        qaId,
        answer: '因为装配序列跨度较长，需要保留远期累积变形惩罚的梯度信号。',
        meaningful: true,
      },
    });
    assert.equal(synced.structuredContent.item.answer.includes('远期累积变形惩罚'), true);

    // 6b. Whole-paper general Q&A (no selectedText) + direct-chat fallback Q&A creation
    const generalQa = await client.callTool('app_add_qa', {
      docId,
      page: 2,
      kind: 'general',
      scope: 'paper',
      question: '这篇论文的核心创新与隐含假设是什么？',
      meaningful: true,
    });
    assert.equal(generalQa.item.kind, 'general');
    assert.equal(generalQa.item.scope, 'paper');
    assert.equal(generalQa.item.selectedText, '');
    await client.callTool('record_qa_answer', {
      docId,
      qaId: generalQa.item.id,
      answer: '核心创新是将执行器布置建模为序列决策；隐含假设为结构刚度线性叠加。',
      meaningful: true,
    });

    const directFallbackQa = await client.callTool('record_qa_answer', {
      docId,
      kind: 'general',
      scope: 'paper',
      question: '适合组会汇报的关键结论有哪些？',
      answer: '重点强调序列策略相比贪心基线降低装配变形的实验收益。',
      meaningful: true,
    });
    assert.equal(directFallbackQa.item.kind, 'general');
    assert.equal(directFallbackQa.item.scope, 'paper');

    const refreshed = await client.callTool('app_refresh_paper', { docId });
    assert.equal(refreshed.obsidianNoteExists, false);
    assert.equal(refreshed.record.qa.find((item) => item.id === qaId).answer, synced.structuredContent.item.answer);
    assert.equal(refreshed.record.qa.length, 3);

    // 7. Snip PNG save & attach to Q&A so reading bundle exposes snipAssets for PPT handoff
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=';
    const snip = await client.request('tools/call', {
      name: 'app_save_snip',
      arguments: { docId, page: 2, dataUrl: tinyPng },
    });
    assert.ok(fs.existsSync(snip.structuredContent.snipPath));
    await client.callTool('app_add_qa', {
      docId,
      page: 2,
      kind: 'snip',
      question: '解读图 2 变形对比曲线',
      snipPath: snip.structuredContent.snipPath,
      answer: '图 2 显示所提策略在多步后变形收敛更快。',
      meaningful: true,
    });

    // 8. Reading bundle & Obsidian export with Core Summary at top
    const bundle = await client.request('tools/call', {
      name: 'get_paper_reading_bundle',
      arguments: { docId },
    });
    assert.equal(bundle.structuredContent.annotations.length, 1);
    assert.equal(bundle.structuredContent.qa.length, 4);
    assert.equal(bundle.structuredContent.obsidianNoteExists, false);
    assert.equal(bundle.structuredContent.snipAssets.length, 1);
    assert.equal(bundle.structuredContent.snipAssets[0].snipPath, snip.structuredContent.snipPath);
    assert.equal(bundle.structuredContent.presentationSettings.skillMode, 'ppt-master');
    assert.equal(bundle.structuredContent.defaultTemplate.id, 'tpl_school');
    assert.equal(bundle.structuredContent.defaultTemplate.kind, 'pptx');
    assert.equal(bundle.structuredContent.defaultTemplate.exists, true);

    const exported = await client.request('tools/call', {
      name: 'save_obsidian_note',
      arguments: {
        docId,
        summaryMarkdown: '- **研究问题**：机身装配序列执行器布置优化。\n- **核心结论**：RL 策略显著降低变形。',
      },
    });
    const outPath = exported.structuredContent.outputPath;
    assert.ok(fs.existsSync(outPath));
    const md = fs.readFileSync(outPath, 'utf8');
    assert.ok(md.includes('## 核心摘要'));
    assert.ok(md.includes('## 高亮批注与中英对照'));
    assert.ok(md.includes('序列执行器布置能够降低装配变形。'));
    assert.ok(md.includes('## 阅读问答精选'));
    assert.ok(md.includes('### Q2. 这篇论文的核心创新与隐含假设是什么？ (全文)'));
    assert.ok(md.indexOf('## 核心摘要') < md.indexOf('## 高亮批注与中英对照'));

    const refreshedAfter = await client.callTool('app_refresh_paper', { docId });
    assert.equal(refreshedAfter.obsidianNoteExists, true);
    const bundleAfter = await client.callTool('get_paper_reading_bundle', { docId });
    assert.equal(bundleAfter.obsidianNoteExists, true);
    assert.equal(bundleAfter.lastObsidianPath, outPath);
  } finally {
    await client.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Obsidian exports disambiguate filenames and preserve handwritten sections', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-pilot-obsidian-'));
  const vault = path.join(root, 'vault');
  const client = new McpStdioClient({ HOME: root, USERPROFILE: root, PAPER_PILOT_DATA_DIR: path.join(root, 'data') });
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'paper-pilot-obsidian-test', version: '0.2.0' },
    });
    client.notify('notifications/initialized');

    const docIds = [];
    for (const [folder, text] of [['first', 'First paper.'], ['second', 'Different paper.']]) {
      const dir = path.join(root, folder);
      const pdfPath = path.join(dir, 'Reading.pdf');
      fs.mkdirSync(dir);
      fs.writeFileSync(pdfPath, makeTwoPagePdf([text, PAGE_TEXT[1]]));
      const opened = await client.callTool('app_open_paper', { source: 'local', pdfPath, year: '2026' });
      docIds.push(opened.record.meta.docId);
    }
    const [firstId, secondId] = docIds;
    assert.notEqual(firstId, secondId);
    const exportRaw = (docId, options) => client.callTool('app_export_obsidian_raw', { docId, targetDir: vault, ...options });
    const save = (docId, options) => client.callTool('save_obsidian_note', { docId, targetDir: vault, ...options });
    const read = (file) => fs.readFileSync(file, 'utf8');
    const managedStart = '<!-- paper-pilot:managed:start -->';
    const managedEnd = '<!-- paper-pilot:managed:end -->';
    const personal = '## My Personal Notes\nKeep this handwritten section.';

    const first = await exportRaw(firstId);
    const original = read(first.outputPath);
    assert.equal(first.outputPath, path.join(vault, '2026 - Reading.md'));
    const second = await exportRaw(secondId);
    assert.equal(second.outputPath, path.join(vault, `2026 - Reading (${secondId.slice(0, 8)}).md`));
    assert.equal(second.deduplicated, true);
    assert.equal(read(first.outputPath), original);
    assert.match(read(second.outputPath), new RegExp(`^doc_id: ${secondId}$`, 'm'));
    assert.equal((await exportRaw(secondId)).outputPath, second.outputPath);

    fs.appendFileSync(first.outputPath, `\n${personal}\n`);
    await client.callTool('app_add_annotation', {
      docId: firstId, page: 1, color: 'blue', selectedText: 'New highlight.',
    });
    const rendered = await save(firstId, { summaryMarkdown: 'Updated summary.' });
    assert.equal(rendered.outputPath, first.outputPath);
    assert.equal(rendered.preservedUserContent, true);
    const renderedText = read(first.outputPath);
    assert.ok(renderedText.includes('## 核心摘要\n\nUpdated summary.'));
    assert.ok(renderedText.includes('> New highlight.'));
    assert.ok(renderedText.endsWith(`${managedEnd}\n\n${personal}\n`));

    const ai = await save(firstId, {
      markdownContent: '---\ntitle: Reading\n---\n\n# Reading\n\n## 核心摘要\n\nAI-synthesized summary.',
    });
    assert.equal(ai.preservedUserContent, true);
    const aiText = read(ai.outputPath);
    assert.ok(aiText.includes(`${managedStart}\n\n# Reading`));
    assert.ok(aiText.includes(`AI-synthesized summary.\n\n${managedEnd}\n\n${personal}`));
    assert.match(aiText, new RegExp(`^doc_id: ${firstId}$`, 'm'));
    assert.equal(ai.bytesWritten, Buffer.byteLength(aiText));
    const raw = await exportRaw(firstId);
    assert.equal(raw.preservedUserContent, true);
    assert.ok(read(raw.outputPath).endsWith(`${managedEnd}\n\n${personal}\n`));

    const legacy = path.join(vault, 'Legacy.md');
    const legacyText = [
      '---', `doc_id: "${firstId}" # Generated by an older export`, '---',
      '', '## 核心摘要', 'Old summary.',
      '', '## 高亮批注与中英对照', '~~~markdown', '## Fenced heading', '~~~',
      '', personal, '', '## Next Steps', 'Revisit page 2.',
    ].join('\r\n');
    fs.writeFileSync(legacy, legacyText);
    const migrated = await save(firstId, {
      fileName: 'Legacy.md',
      markdownContent: `# Reading\n\n${managedStart}\n\nNew managed content.\n\n${managedEnd}`,
    });
    assert.equal(migrated.outputPath, legacy);
    assert.equal(migrated.preservedUserContent, true);
    const migratedText = read(legacy);
    assert.equal(migratedText.split(managedStart).length, 2);
    assert.ok(migratedText.includes(`New managed content.\n\n${managedEnd}\n\n## My Personal Notes`));
    assert.ok(migratedText.includes('## Next Steps\r\nRevisit page 2.'));
    assert.doesNotMatch(migratedText, /Old summary|Fenced heading/);
    const replaced = await exportRaw(firstId, { fileName: 'Legacy.md', overwrite: true });
    assert.equal(replaced.outputPath, legacy);
    assert.doesNotMatch(read(legacy), /My Personal Notes|Next Steps/);

    const handwritten = path.join(vault, 'Handwritten.md');
    const occupiedSuffix = path.join(vault, `Handwritten (${secondId.slice(0, 8)}).md`);
    fs.writeFileSync(handwritten, personal);
    fs.writeFileSync(occupiedSuffix, `---\ndoc_id: ${firstId}\n---\nOther paper.`);
    const numbered = await save(secondId, { fileName: 'Handwritten.md', summaryMarkdown: 'Separate note.' });
    assert.equal(numbered.outputPath, path.join(vault, `Handwritten (${secondId.slice(0, 8)}-2).md`));
    assert.equal(numbered.deduplicated, true);
    assert.equal(read(handwritten), personal);
    assert.ok(read(occupiedSuffix).endsWith('Other paper.'));
    const forced = await save(secondId, { fileName: 'Handwritten.md', overwrite: true });
    assert.equal(forced.outputPath, handwritten);
    assert.doesNotMatch(read(handwritten), /Keep this handwritten section/);
  } finally {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
