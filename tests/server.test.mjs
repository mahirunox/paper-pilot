import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'dist', 'server.mjs');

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
  const samplePdfBytes = Buffer.from('%PDF-1.4\n% Sample test PDF payload\n%%EOF\n', 'utf8');
  fs.writeFileSync(samplePdf, samplePdfBytes);

  const client = new McpStdioClient({ PAPER_PILOT_DATA_DIR: dataDir });
  try {
    // 1. Initialize
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': {},
        },
      },
      clientInfo: { name: 'paper-pilot-test', version: '0.1.0' },
    });
    assert.equal(init.serverInfo.name, 'paper-pilot');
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
      eps.map((e) => e.type).sort(),
      ['aux_pane', 'global'],
    );
    const oaiEps = openTool._meta?.['openai/ui']?.entrypoints || [];
    assert.deepEqual(
      oaiEps.map((e) => e.type).sort(),
      ['global', 'thread'],
    );

    const fileTool = toolMap.get('view_pdf_file');
    assert.equal(fileTool._meta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.type, 'file');
    assert.deepEqual(fileTool._meta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.extensions, ['.pdf']);
    assert.equal(fileTool._meta?.['openai/ui']?.entrypoints?.[0]?.type, 'file');
    assert.deepEqual(fileTool._meta?.['openai/ui']?.entrypoints?.[0]?.extensions, ['.pdf']);

    // 3. Verify UI HTML resource MIME & content
    const resRead = await client.request('resources/read', { uri: 'ui://paper-pilot/app.html' });
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('<!doctype html>') || resRead.contents[0].text.includes('<!DOCTYPE html>'));

    // 4. Settings: save API key & Obsidian vault, confirm API key is stripped from public view
    const savedSettings = await client.request('tools/call', {
      name: 'app_save_settings',
      arguments: {
        translator: { provider: 'deepseek', apiKey: 'sk-secret-test-key' },
        obsidian: { vaultDir, notesSubdir: 'Paper Notes' },
      },
    });
    assert.equal(savedSettings.structuredContent.settings.translator.hasApiKey, true);
    assert.equal('apiKey' in savedSettings.structuredContent.settings.translator, false);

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

    const chunk = await client.request('tools/call', {
      name: 'app_read_pdf_chunk',
      arguments: { docId, offset: 0, length: 1024 },
    });
    assert.equal(Buffer.from(chunk.structuredContent.base64, 'base64').toString('utf8'), samplePdfBytes.toString('utf8'));
    assert.equal(chunk.structuredContent.done, true);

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
        page: 3,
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

    // 7. Snip PNG save
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=';
    const snip = await client.request('tools/call', {
      name: 'app_save_snip',
      arguments: { docId, page: 3, dataUrl: tinyPng },
    });
    assert.ok(fs.existsSync(snip.structuredContent.snipPath));

    // 8. Reading bundle & Obsidian export with Core Summary at top
    const bundle = await client.request('tools/call', {
      name: 'get_paper_reading_bundle',
      arguments: { docId },
    });
    assert.equal(bundle.structuredContent.annotations.length, 1);
    assert.equal(bundle.structuredContent.qa.length, 1);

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
    assert.ok(md.indexOf('## 核心摘要') < md.indexOf('## 高亮批注与中英对照'));

    // 9. Local Zotero DB test (if present on machine)
    if (fs.existsSync(path.join(os.homedir(), 'Zotero', 'zotero.sqlite'))) {
      const zRes = await client.request('tools/call', {
        name: 'app_zotero_list',
        arguments: { limit: 20 },
      });
      assert.equal(zRes.structuredContent.available, true);
      assert.ok(Array.isArray(zRes.structuredContent.papers));
    }
  } finally {
    await client.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
