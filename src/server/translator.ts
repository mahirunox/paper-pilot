import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettings } from './store.js';
import type { TranslatorProvider, TranslatorSettings } from './types.js';

export interface TranslateRequest {
  text: string;
  contextSnippet?: string;
  mathHint?: string;
  providerOverride?: TranslatorProvider;
  agyModelOverride?: string;
}

export interface TranslateResult {
  ok: boolean;
  translation: string;
  providerUsed: TranslatorProvider;
  modelUsed: string;
  cached?: boolean;
  latencyMs: number;
  fallbackToChat?: boolean;
  error?: string;
}

export interface TranslatorStatus {
  agyFlashAvailable: boolean;
  agyFlashReason: string;
  agyDefaultModels: Array<{ id: string; label: string; note: string }>;
  apiPresets: Array<{
    provider: TranslatorProvider;
    label: string;
    baseUrl: string;
    defaultModel: string;
    requiresKey: boolean;
  }>;
}

const TRANSLATION_CACHE = new Map<string, string>();
const MAX_CACHE = 1000;

const FREE_GTX_URL_BASE = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t';
const FREE_DICT_URL_BASE = 'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto';

// Per-endpoint 429 cooldown so a rate-limited edge node isn't hammered on consecutive selections
const endpointCooldownUntil: Record<'gtx' | 'dict', number> = { gtx: 0, dict: 0 };
let lastWarmAt = 0;

/**
 * Non-blocking TCP/TLS keep-alive pre-warm triggered when opening a paper,
 * eliminating ~1-2s cold handshake penalty on the user's first text selection.
 */
export function warmTranslatorConnections(): void {
  const now = Date.now();
  if (now - lastWarmAt < 45_000) return;
  lastWarmAt = now;

  try {
    const settings = loadSettings().translator;
    const provider = settings.provider || 'free_google';
    if (provider === 'free_google') {
      const headers = {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'Mozilla/5.0',
      };
      const body = 'q=ok';
      if (now >= endpointCooldownUntil.gtx) {
        fetch(`${FREE_GTX_URL_BASE}&tl=zh-CN`, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(2500),
        })
          .then((r) => {
            if (r.status === 429) endpointCooldownUntil.gtx = Date.now() + 20_000;
            return r.text();
          })
          .catch(() => {});
      }
      if (now >= endpointCooldownUntil.dict) {
        fetch(`${FREE_DICT_URL_BASE}&tl=zh-CN`, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(2500),
        })
          .then((r) => {
            if (r.status === 429) endpointCooldownUntil.dict = Date.now() + 20_000;
            return r.text();
          })
          .catch(() => {});
      }
    } else if (provider !== 'agy_flash') {
      const preset = API_PRESETS.find((p) => p.provider === provider);
      const base = (settings.apiBaseUrl || preset?.baseUrl || '').trim();
      if (base) {
        try {
          const origin = new URL(base).origin;
          fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(2000) })
            .then((r) => r.arrayBuffer())
            .catch(() => {});
        } catch {
          // ignore malformed URL
        }
      }
    }
  } catch {
    // Never let background warm-up throw
  }
}

export const AGY_MODEL_OPTIONS = [
  {
    id: 'flash_lite',
    label: 'AGY Flash Lite（最轻量极速）',
    note: '自动路由至 AGY 当前最轻量低耗模型',
  },
  {
    id: 'flash',
    label: 'AGY Flash（标准极速）',
    note: '自动路由至 AGY 当前标准 Flash 档位',
  },
  {
    id: 'gemini-4-hydrogen-low',
    label: 'Gemini 4 Hydrogen (Low)',
    note: '低思考强度，全计划可用且速度快',
  },
  {
    id: 'gemini-4-hydrogen-medium',
    label: 'Gemini 4 Hydrogen (Medium)',
    note: '平衡长难句与数学语境理解',
  },
];

export const API_PRESETS: TranslatorStatus['apiPresets'] = [
  {
    provider: 'deepseek',
    label: 'DeepSeek API（高性价比推荐）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
  },
  {
    provider: 'gemini_api',
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
  },
  {
    provider: 'ollama',
    label: 'Ollama 本地模型（免 Key）',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
  },
  {
    provider: 'openai_compatible',
    label: '自定义 OpenAI 兼容接口',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    requiresKey: true,
  },
];

const AGY_STATUS_TTL_MS = 60_000;
let cachedAgyStatus: { value: { available: boolean; reason: string }; expiresAt: number } | null = null;

const PROXY_TTL_MS = 120_000;
let cachedProxy: { url: string; expiresAt: number } | null = null;

function detectSystemProxyUrl(): string {
  const fromEnv =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  const now = Date.now();
  if (cachedProxy && now < cachedProxy.expiresAt) {
    return cachedProxy.url;
  }
  let detected = '';
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 800 });
      const httpsEnabled = /HTTPSEnable\s*:\s*1/.test(out);
      const httpEnabled = /HTTPEnable\s*:\s*1/.test(out);
      if (httpsEnabled) {
        const host = out.match(/HTTPSProxy\s*:\s*(\S+)/)?.[1];
        const port = out.match(/HTTPSPort\s*:\s*(\d+)/)?.[1];
        if (host && port) detected = `http://${host}:${port}`;
      }
      if (!detected && httpEnabled) {
        const host = out.match(/HTTPProxy\s*:\s*(\S+)/)?.[1];
        const port = out.match(/HTTPPort\s*:\s*(\d+)/)?.[1];
        if (host && port) detected = `http://${host}:${port}`;
      }
    } catch {
      detected = '';
    }
  } else if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { encoding: 'utf8', timeout: 800 },
      );
      if (/ProxyEnable\s+REG_DWORD\s+0x1/i.test(out)) {
        const server = out.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)?.[1]?.trim();
        if (server) {
          // Handle either "127.0.0.1:7890" or "http=127.0.0.1:7890;https=127.0.0.1:7890"
          const httpsPart = server.match(/https=([^;]+)/i)?.[1] || server.match(/http=([^;]+)/i)?.[1] || server;
          detected = /^https?:\/\//i.test(httpsPart) ? httpsPart : `http://${httpsPart}`;
        }
      }
    } catch {
      detected = '';
    }
  }
  cachedProxy = { url: detected, expiresAt: now + PROXY_TTL_MS };
  return detected;
}

function curlPostFormViaProxy(url: string, text: string, proxyUrl: string): Promise<string> {
  const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
  return new Promise((resolve, reject) => {
    execFile(
      curlBin,
      [
        '-sS',
        '-f',
        '-m',
        '8',
        '-x',
        proxyUrl,
        '-X',
        'POST',
        '-H',
        'User-Agent: Mozilla/5.0',
        '--data-urlencode',
        `q=${text}`,
        url,
      ],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      },
    );
  });
}

export async function checkAgyFlashStatus(): Promise<{ available: boolean; reason: string }> {
  const now = Date.now();
  if (cachedAgyStatus && now < cachedAgyStatus.expiresAt) {
    return cachedAgyStatus.value;
  }
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !token) {
    const val = {
      available: false,
      reason:
        '当前 Antigravity MCP 插件进程未开放后台静默会话 Token，建议优先使用「免费快译（免 Key）」或「DeepSeek API」，需要深译时一键点「发给左侧 AGY 翻译」。',
    };
    cachedAgyStatus = { value: val, expiresAt: now + AGY_STATUS_TTL_MS };
    return val;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    const res = await fetch(`http://${addr}/healthz`, { signal: controller.signal });
    clearTimeout(timer);
    const val = res.ok
      ? { available: true, reason: `已连接本地 Antigravity 服务 (${addr})` }
      : { available: false, reason: `Antigravity 服务健康检查返回 HTTP ${res.status}` };
    cachedAgyStatus = { value: val, expiresAt: now + AGY_STATUS_TTL_MS };
    return val;
  } catch (err) {
    const val = {
      available: false,
      reason: `无法连接本地 Antigravity 服务：${err instanceof Error ? err.message : String(err)}`,
    };
    cachedAgyStatus = { value: val, expiresAt: now + AGY_STATUS_TTL_MS };
    return val;
  }
}

export async function getTranslatorStatus(): Promise<TranslatorStatus> {
  const agy = await checkAgyFlashStatus();
  return {
    agyFlashAvailable: agy.available,
    agyFlashReason: agy.reason,
    agyDefaultModels: AGY_MODEL_OPTIONS,
    apiPresets: API_PRESETS,
  };
}

function buildAcademicPrompt(
  text: string,
  contextSnippet: string | undefined,
  settings: TranslatorSettings,
  mathHint?: string,
): string {
  const targetLang = settings.targetLang || '中文';
  const domain = settings.domainHint || '科研学术论文';
  const lines = [
    `请将下面这段来自 PDF 学术论文的英文准确、自然地翻译为${targetLang}。`,
    `领域参考：${domain}。`,
    '严格要求：',
    '1. 只输出译文本身，不要添加任何前缀、解释、引号或额外客套话。',
    '2. 数学公式与符号排版（非常重要）：所有数学变量、上下标、分式、范数、集合、矩阵、求和与算子必须使用规范的行内 LaTeX（`$...$`）或独立公式（`$$...$$`）表示，例如 `$\\lambda_u = \\frac{\\lambda(A+B)}{P}$`、`$\\mathbf{n}_d \\in \\mathbb{R}^P$`、`$\\|\\boldsymbol{d}\\|_1 = \\sum_{p=1}^P |\\mathcal{Q}_p| |\\check{d}_p|$`。',
    '3. 修复 PDF 文本层常见抽取失真：如双竖线范数被抽成 `//d//1` 应还原为 `$\\|\\boldsymbol{d}\\|_1$`，扁平上下标如 `RQ×P` 还原为 `$\\mathbb{R}^{Q \\times P}$`，若提供了「PDF 几何排版线索」中的 `\\frac{...}{...}` 或上下标请优先参考其真实数学结构；严禁臆造原文不存在的符号。',
    '4. 保留关键英文专业缩写（必要时首次可在括号中保留原词），不要调用任何工具。',
  ];
  if (mathHint && mathHint.trim()) {
    lines.push('', '【PDF 几何排版线索（由字形坐标还原的分式/上下标参考）】', mathHint.trim().slice(0, 1200));
  }
  if (contextSnippet && contextSnippet.trim() && contextSnippet.trim() !== text.trim()) {
    lines.push('', '【周边语境（仅作消歧参考，不要翻译此段）】', contextSnippet.trim().slice(0, 600));
  }
  lines.push('', '【待翻译原文】', text.trim());
  return lines.join('\n');
}

function getAppDataDir(): string {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

function extractReplyFromTranscript(conversationId: string): string {
  const logsDir = path.join(getAppDataDir(), 'brain', conversationId, '.system_generated', 'logs');
  for (const fileName of ['transcript_full.jsonl', 'transcript.jsonl']) {
    const filePath = path.join(logsDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    const rawLines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    for (let i = rawLines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(rawLines[i]) as Record<string, unknown>;
        if (entry.type === 'PLANNER_RESPONSE' && typeof entry.content === 'string' && entry.content.trim()) {
          return entry.content.trim();
        }
      } catch {
        // Ignore malformed lines
      }
    }
  }
  return '';
}

async function translateViaAgyFlash(
  text: string,
  contextSnippet: string | undefined,
  settings: TranslatorSettings,
  modelOverride?: string,
  mathHint?: string,
): Promise<{ translation: string; modelUsed: string; fallbackToChat?: boolean; error?: string }> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const model = (modelOverride || settings.agyModel || 'flash_lite').trim();

  if (!addr || !token) {
    return {
      translation: '',
      modelUsed: model,
      fallbackToChat: true,
      error: 'AGY MCP 环境未开放后台静默会话 Token，可一键发往左侧对话翻译，或在设置中切换 DeepSeek / 免费快译。',
    };
  }

  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': token,
  };

  let conversationId = '';
  try {
    const body: Record<string, unknown> = {
      title: '_paper_pilot_translate',
      model,
      tags: ['paper-pilot-translate'],
      prompt: [{ text: buildAcademicPrompt(text, contextSnippet, settings, mathHint) }],
    };
    if (process.env.ANTIGRAVITY_PROJECT_ID) {
      body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
    }

    const createRes = await fetch(`http://${addr}/product.v1.ConversationService/CreateConversation`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => '');
      return {
        translation: '',
        modelUsed: model,
        fallbackToChat: true,
        error: `AGY 内置模型调用失败 (HTTP ${createRes.status})：${errText.slice(0, 160)}`,
      };
    }

    const created = (await createRes.json()) as {
      id?: string;
      conversation?: { id?: string };
    };
    conversationId = created.conversation?.id || created.id || '';
    if (!conversationId) {
      return {
        translation: '',
        modelUsed: model,
        fallbackToChat: true,
        error: 'AGY 未返回会话 ID。',
      };
    }

    const startedAt = Date.now();
    const deadline = startedAt + 35_000;
    let sawRunning = false;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 260));
      const statusRes = await fetch(`http://${addr}/product.v1.ConversationService/GetConversation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId }),
      });
      if (!statusRes.ok) break;
      const payload = (await statusRes.json()) as {
        state?: { runState?: string };
        conversation?: { state?: { runState?: string } };
      };
      const runState = payload.state?.runState || payload.conversation?.state?.runState;
      if (runState === 'RUN_STATE_RUNNING') {
        sawRunning = true;
        continue;
      }
      if (runState === 'RUN_STATE_IDLE') {
        // Brief flush wait for transcript log
        await new Promise((r) => setTimeout(r, 150));
        const reply = extractReplyFromTranscript(conversationId);
        if (reply) {
          return { translation: reply, modelUsed: model };
        }
        // If we haven't seen RUNNING yet and it's early, wait for the turn to kick off
        if (!sawRunning && Date.now() - startedAt < 5_000) {
          continue;
        }
        break;
      }
      if (runState === 'RUN_STATE_CANCELLING') {
        break;
      }
    }

    return {
      translation: '',
      modelUsed: model,
      fallbackToChat: true,
      error: 'AGY 后台翻译超时或未产出文本，建议改用左侧对话或配置 DeepSeek API。',
    };
  } catch (err) {
    return {
      translation: '',
      modelUsed: model,
      fallbackToChat: true,
      error: `AGY 内置翻译连接异常：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (conversationId) {
      // Clean up temporary translation conversation so sidebar stays tidy
      fetch(`http://${addr}/product.v1.ConversationService/DeleteConversation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId }),
      }).catch(() => {});
    }
  }
}

async function translateViaOpenAiCompatible(
  text: string,
  contextSnippet: string | undefined,
  settings: TranslatorSettings,
  provider: TranslatorProvider,
  mathHint?: string,
): Promise<{ translation: string; modelUsed: string; error?: string }> {
  const preset = API_PRESETS.find((p) => p.provider === provider);
  const baseUrl = (settings.apiBaseUrl || preset?.baseUrl || '').replace(/\/+$/, '');
  const model = (settings.model || preset?.defaultModel || 'deepseek-chat').trim();
  const apiKey = (settings.apiKey || '').trim();

  if (!baseUrl) {
    return { translation: '', modelUsed: model, error: '请在设置中填写 API Base URL。' };
  }
  if (preset?.requiresKey !== false && !apiKey) {
    return {
      translation: '',
      modelUsed: model,
      error: `尚未配置 ${preset?.label || provider} 的 API Key，请在右上角「设置」中填入。`,
    };
  }

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.15,
        messages: [
          {
            role: 'system',
            content:
              'You are a precise academic paper translator. Output ONLY the clean translation without explanations, preamble, or outer code fences. Format all mathematical notation, variables, subscripts/superscripts, norms, and fractions using valid inline LaTeX ($...$) or display LaTeX ($$...$$), repairing PDF text-extraction artifacts using any provided geometric layout hints without inventing unseen symbols.',
          },
          {
            role: 'user',
            content: buildAcademicPrompt(text, contextSnippet, settings, mathHint),
          },
        ],
      }),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        translation: '',
        modelUsed: model,
        error: `API 返回 HTTP ${res.status}：${errBody.slice(0, 220)}`,
      };
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      return { translation: '', modelUsed: model, error: '模型返回内容为空。' };
    }
    return { translation: content, modelUsed: model };
  } catch (err) {
    return {
      translation: '',
      modelUsed: model,
      error: `请求翻译 API 失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function splitForFreeTranslate(text: string, maxLen = 1600): string[] {
  const cleaned = text.trim();
  if (cleaned.length <= maxLen) return [cleaned];
  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt < maxLen * 0.4) splitAt = remaining.lastIndexOf('. ', maxLen);
    if (splitAt < maxLen * 0.4) splitAt = remaining.lastIndexOf(' ', maxLen);
    if (splitAt <= 0) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt + 1).trim());
    remaining = remaining.slice(splitAt + 1).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function parseGoogleGtxResponse(raw: string): string {
  const json = JSON.parse(raw) as unknown[];
  const segments = Array.isArray(json[0]) ? json[0] : [];
  return segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
}

function parseGoogleDictResponse(raw: string): string {
  const json = JSON.parse(raw) as unknown;
  if (Array.isArray(json)) {
    return json
      .map((item) => {
        if (typeof item === 'string') return item;
        if (Array.isArray(item) && typeof item[0] === 'string') return item[0];
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

async function callFreeEndpoint(
  kind: 'gtx' | 'dict',
  url: string,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ text: string; modelUsed: string }> {
  const res = await fetch(url, { method: 'POST', headers, body, signal });
  if (res.status === 429) {
    endpointCooldownUntil[kind] = Date.now() + 20_000;
    throw new Error(`${kind} HTTP 429`);
  }
  if (!res.ok) {
    throw new Error(`${kind} HTTP ${res.status}`);
  }
  const raw = await res.text();
  const out = kind === 'gtx' ? parseGoogleGtxResponse(raw) : parseGoogleDictResponse(raw);
  if (!out) {
    throw new Error(`${kind} empty response`);
  }
  return { text: out, modelUsed: kind === 'gtx' ? 'free-gtx' : 'free-dict' };
}

async function translateFreeChunk(chunk: string, tl: string): Promise<{ text: string; modelUsed: string }> {
  const gtxUrl = `${FREE_GTX_URL_BASE}&tl=${encodeURIComponent(tl)}`;
  const dictUrl = `${FREE_DICT_URL_BASE}&tl=${encodeURIComponent(tl)}`;
  const body = new URLSearchParams({ q: chunk }).toString();
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'User-Agent': 'Mozilla/5.0',
  };

  let lastErr = '';
  const now = Date.now();
  const candidates: Array<{ kind: 'gtx' | 'dict'; url: string }> = [];
  if (now >= endpointCooldownUntil.gtx) candidates.push({ kind: 'gtx', url: gtxUrl });
  if (now >= endpointCooldownUntil.dict) candidates.push({ kind: 'dict', url: dictUrl });
  // If both are cooling down, still try both so user isn't blocked
  if (candidates.length === 0) {
    candidates.push({ kind: 'dict', url: dictUrl }, { kind: 'gtx', url: gtxUrl });
  }

  // 1. Parallel race across healthy direct endpoints (cancels slower request immediately upon first win)
  const controllers = candidates.map(() => new AbortController());
  const hardTimeout = setTimeout(() => {
    for (const c of controllers) c.abort();
  }, 4500);
  try {
    const winner = await Promise.any(
      candidates.map((cand, idx) =>
        callFreeEndpoint(cand.kind, cand.url, body, headers, controllers[idx].signal).then((res) => ({
          idx,
          res,
        })),
      ),
    );
    clearTimeout(hardTimeout);
    controllers.forEach((c, idx) => {
      if (idx !== winner.idx) c.abort();
    });
    return winner.res;
  } catch (err) {
    clearTimeout(hardTimeout);
    for (const c of controllers) c.abort();
    if (err instanceof AggregateError && err.errors.length > 0) {
      lastErr = err.errors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ');
    } else {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Fallback through system HTTP proxy (for macOS/Windows proxy users without TUN)
  const proxyUrl = detectSystemProxyUrl();
  if (proxyUrl) {
    for (const cand of [
      { kind: 'dict' as const, url: dictUrl },
      { kind: 'gtx' as const, url: gtxUrl },
    ]) {
      try {
        const raw = await curlPostFormViaProxy(cand.url, chunk, proxyUrl);
        const out = cand.kind === 'gtx' ? parseGoogleGtxResponse(raw) : parseGoogleDictResponse(raw);
        if (out) {
          return { text: out, modelUsed: `free-${cand.kind}-proxy` };
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }

  throw new Error(lastErr || '免费翻译接口暂不可达');
}

async function translateViaFreeGoogle(
  text: string,
  targetLang: string,
): Promise<{ translation: string; modelUsed: string; fallbackToChat?: boolean; error?: string }> {
  const tl = /en/i.test(targetLang) ? 'en' : 'zh-CN';
  const chunks = splitForFreeTranslate(text);
  try {
    const parts: string[] = [];
    let modelUsed = 'free-google-gtx';
    for (const chunk of chunks) {
      const res = await translateFreeChunk(chunk, tl);
      parts.push(res.text);
      modelUsed = res.modelUsed;
    }
    const out = parts.join('\n').trim();
    if (!out) {
      return {
        translation: '',
        modelUsed,
        fallbackToChat: true,
        error: '免费快译返回结果为空，可点击下方按钮交由左侧 AGY 翻译。',
      };
    }
    return { translation: out, modelUsed };
  } catch (err) {
    return {
      translation: '',
      modelUsed: 'free-google-gtx',
      fallbackToChat: true,
      error: `免费快译网络暂不可达（${err instanceof Error ? err.message : String(err)}），可一键「发给左侧 AGY 翻译」或配置 DeepSeek API。`,
    };
  }
}

export async function translateText(req: TranslateRequest): Promise<TranslateResult> {
  const started = Date.now();
  const cleaned = req.text.trim();
  if (!cleaned) {
    return {
      ok: false,
      translation: '',
      providerUsed: 'free_google',
      modelUsed: '',
      latencyMs: 0,
      error: '未选中可翻译的文本。',
    };
  }

  const settings = loadSettings().translator;
  const provider = req.providerOverride || settings.provider || 'free_google';
  const modelKey =
    provider === 'agy_flash'
      ? req.agyModelOverride || settings.agyModel
      : provider === 'free_google'
        ? 'free-google-gtx'
        : settings.model;

  const cacheKey = `${provider}::${modelKey}::${cleaned}::${(req.mathHint || '').trim()}`;
  const cached = TRANSLATION_CACHE.get(cacheKey);
  if (cached) {
    // Refresh LRU position
    TRANSLATION_CACHE.delete(cacheKey);
    TRANSLATION_CACHE.set(cacheKey, cached);
    return {
      ok: true,
      translation: cached,
      providerUsed: provider,
      modelUsed: modelKey,
      cached: true,
      latencyMs: Date.now() - started,
    };
  }

  let res: { translation: string; modelUsed: string; fallbackToChat?: boolean; error?: string };
  if (provider === 'agy_flash') {
    res = await translateViaAgyFlash(cleaned, req.contextSnippet, settings, req.agyModelOverride, req.mathHint);
  } else if (provider === 'free_google') {
    res = await translateViaFreeGoogle(cleaned, settings.targetLang);
  } else {
    res = await translateViaOpenAiCompatible(cleaned, req.contextSnippet, settings, provider, req.mathHint);
  }

  if (res.translation) {
    if (TRANSLATION_CACHE.size >= MAX_CACHE) {
      const oldest = TRANSLATION_CACHE.keys().next().value;
      if (oldest) TRANSLATION_CACHE.delete(oldest);
    }
    TRANSLATION_CACHE.set(cacheKey, res.translation);
    return {
      ok: true,
      translation: res.translation,
      providerUsed: provider,
      modelUsed: res.modelUsed,
      latencyMs: Date.now() - started,
    };
  }

  return {
    ok: false,
    translation: '',
    providerUsed: provider,
    modelUsed: res.modelUsed,
    latencyMs: Date.now() - started,
    fallbackToChat: res.fallbackToChat,
    error: res.error || '翻译失败。',
  };
}
