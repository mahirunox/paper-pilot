#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PLUGIN_NAME = 'paper-pilot';
const MARKETPLACE_NAME = 'paperpilot-local';
const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;

function parseArgs(argv) {
  const opts = {
    agy: false,
    codex: false,
    rebuild: false,
    agyTarget: '',
    codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    dataDir: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agy') opts.agy = true;
    else if (a === '--codex') opts.codex = true;
    else if (a === '--all') {
      opts.agy = true;
      opts.codex = true;
    } else if (a === '--rebuild') opts.rebuild = true;
    else if (a === '--target' && argv[i + 1]) {
      opts.agyTarget = argv[++i];
      opts.agy = true;
    } else if (a === '--codex-home' && argv[i + 1]) {
      opts.codexHome = argv[++i];
      opts.codex = true;
    } else if (a === '--data-dir' && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/install.mjs [options]

Options:
  --agy                Install Antigravity plugin (default if neither --agy nor --codex is passed)
  --codex              Install for OpenAI Codex Desktop App / CLI (MCP server + Skill + plugin bundle)
  --all                Install for both Antigravity and Codex Desktop App (sharing reading data)
  --rebuild            Force npm run build before installing
  --target <dir>       Custom Antigravity plugin target directory
  --codex-home <dir>   Custom Codex home directory (default: ~/.codex)
  --data-dir <dir>     Custom PAPER_PILOT_DATA_DIR for Codex (default: shared with AGY if present)
`);
      process.exit(0);
    }
  }
  if (!opts.agy && !opts.codex) {
    opts.agy = true;
  }
  return opts;
}

function copyDirClean(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

function ensureBuilt(forceRebuild) {
  const serverPath = path.join(ROOT, 'dist', 'server.mjs');
  const htmlPath = path.join(ROOT, 'dist', 'index.html');
  if (forceRebuild || !fs.existsSync(serverPath) || !fs.existsSync(htmlPath)) {
    console.log('[paper-pilot] Building server and single-file MCP App UI...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(npmCmd, ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (res.status !== 0) {
      process.exit(res.status || 1);
    }
  }
}

function findCodexCli() {
  const candidates = [];
  if (process.env.CODEX_CLI_PATH) candidates.push(process.env.CODEX_CLI_PATH);
  if (process.platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
    candidates.push('/Applications/Codex.app/Contents/Resources/codex');
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], {
    encoding: 'utf8',
  });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

function escapeTomlString(val) {
  return JSON.stringify(val);
}

function upsertCodexConfigToml(codexHome, serverPath, dataDir) {
  const cfgPath = path.join(codexHome, 'config.toml');
  fs.mkdirSync(codexHome, { recursive: true });
  let content = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';

  // Remove any previous [mcp_servers.paper-pilot] and [mcp_servers.paper-pilot.env] sections
  content = content.replace(
    /\n?\[mcp_servers\.(?:"paper-pilot"|paper-pilot)(?:\.env)?\][\s\S]*?(?=\n\[|$)/g,
    '',
  );

  const block = [
    '',
    '[mcp_servers.paper-pilot]',
    `command = ${escapeTomlString(process.execPath)}`,
    `args = [${escapeTomlString(serverPath)}]`,
    '',
    '[mcp_servers.paper-pilot.env]',
    `PAPER_PILOT_DATA_DIR = ${escapeTomlString(dataDir)}`,
    '',
  ].join('\n');

  fs.writeFileSync(cfgPath, `${content.trimEnd()}\n${block}`, 'utf8');
  return cfgPath;
}

function installAntigravity(targetDirOverride) {
  const targetDir = targetDirOverride || path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
  fs.mkdirSync(path.join(targetDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'skills'), { recursive: true });

  for (const f of ['plugin.json', 'mcp_config.json', 'README.md', 'LICENSE']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(targetDir, f));
  }
  fs.copyFileSync(path.join(ROOT, 'assets', 'logo.svg'), path.join(targetDir, 'assets', 'logo.svg'));
  fs.copyFileSync(path.join(ROOT, 'dist', 'server.mjs'), path.join(targetDir, 'dist', 'server.mjs'));
  fs.copyFileSync(path.join(ROOT, 'dist', 'index.html'), path.join(targetDir, 'dist', 'index.html'));
  copyDirClean(path.join(ROOT, 'skills', PLUGIN_NAME), path.join(targetDir, 'skills', PLUGIN_NAME));

  console.log(`[Antigravity] Installed '${PLUGIN_NAME}' to: ${targetDir}`);
}

function registerCodexMarketplace(cli, cliOptions, marketplaceDir, pluginManifest) {
  const installedState = (args) => JSON.parse(
    execFileSync(cli, [...args, '--json'], { ...cliOptions, stdio: 'pipe', encoding: 'utf8' }),
  );
  const sameLocalSource = (source) =>
    typeof source === 'string' && fs.existsSync(source) && fs.realpathSync(source) === fs.realpathSync(marketplaceDir);

  let existingMarketplace = null;
  try {
    existingMarketplace = installedState(['plugin', 'marketplace', 'list']).marketplaces.find(
      (entry) => entry.name === MARKETPLACE_NAME,
    ) || null;
  } catch {
    existingMarketplace = null;
  }

  // If the marketplace is registered from a different path (e.g. migrating from an earlier manual layout),
  // remove the stale registration first so the new source can be registered cleanly.
  if (existingMarketplace && !sameLocalSource(existingMarketplace.root)) {
    try {
      execFileSync(cli, ['plugin', 'remove', PLUGIN_ID], { ...cliOptions, stdio: 'ignore' });
    } catch {
      // Ignore if the plugin was already removed.
    }
    execFileSync(cli, ['plugin', 'marketplace', 'remove', MARKETPLACE_NAME], cliOptions);
    existingMarketplace = null;
  }

  if (!existingMarketplace) {
    execFileSync(cli, ['plugin', 'marketplace', 'add', marketplaceDir], cliOptions);
  }

  // Refresh the cached plugin bundle so version upgrades and --rebuild updates always take effect.
  try {
    execFileSync(cli, ['plugin', 'remove', PLUGIN_ID], { ...cliOptions, stdio: 'ignore' });
  } catch {
    // First install has no prior plugin registration.
  }
  execFileSync(cli, ['plugin', 'add', PLUGIN_ID], cliOptions);

  const { installed } = installedState(['plugin', 'list', '--marketplace', MARKETPLACE_NAME]);
  const active = installed.find((entry) => entry.pluginId === PLUGIN_ID);
  if (!active || !active.enabled || active.version !== pluginManifest.version) {
    throw new Error(`Expected ${PLUGIN_ID} v${pluginManifest.version} to be enabled after installation.`);
  }
}

function installCodex(codexHome, customDataDir) {
  codexHome = path.resolve(codexHome);
  const codexCli = findCodexCli();
  const cliOptions = { env: { ...process.env, CODEX_HOME: codexHome }, stdio: 'inherit' };
  const supportsMarketplace = codexCli &&
    spawnSync(codexCli, ['plugin', 'marketplace', 'add', '--help'], { ...cliOptions, stdio: 'ignore' }).status === 0;
  const marketplaceDir = path.join(codexHome, 'local-marketplaces', MARKETPLACE_NAME);
  const pluginDir = path.join(supportsMarketplace ? marketplaceDir : codexHome, 'plugins', PLUGIN_NAME);
  const legacyPluginDir = path.join(codexHome, 'plugins', PLUGIN_NAME);
  const skillDir = path.join(codexHome, 'skills', PLUGIN_NAME);

  fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
  fs.mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });

  fs.copyFileSync(
    path.join(ROOT, '.codex-plugin', 'plugin.json'),
    path.join(pluginDir, '.codex-plugin', 'plugin.json'),
  );
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(pluginDir, 'README.md'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(pluginDir, 'LICENSE'));
  fs.copyFileSync(path.join(ROOT, 'assets', 'logo.svg'), path.join(pluginDir, 'assets', 'logo.svg'));
  fs.copyFileSync(path.join(ROOT, 'dist', 'server.mjs'), path.join(pluginDir, 'dist', 'server.mjs'));
  fs.copyFileSync(path.join(ROOT, 'dist', 'index.html'), path.join(pluginDir, 'dist', 'index.html'));
  copyDirClean(path.join(ROOT, 'skills', PLUGIN_NAME), path.join(pluginDir, 'skills', PLUGIN_NAME));
  copyDirClean(path.join(ROOT, 'skills', PLUGIN_NAME), skillDir);

  // Share existing Antigravity reading data & DeepSeek/Obsidian settings when present
  const agyDataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_NAME);
  const defaultCodexDataDir = path.join(codexHome, 'plugin-data', PLUGIN_NAME);
  const dataDir = path.resolve(customDataDir || (fs.existsSync(agyDataDir) ? agyDataDir : defaultCodexDataDir));
  fs.mkdirSync(dataDir, { recursive: true });

  const serverPath = path.join(pluginDir, 'dist', 'server.mjs');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  Object.assign(manifest.mcpServers[PLUGIN_NAME], {
    command: process.execPath,
    args: [serverPath],
    cwd: pluginDir,
    env: { PAPER_PILOT_DATA_DIR: dataDir },
  });
  fs.writeFileSync(path.join(pluginDir, '.mcp.json'), JSON.stringify(manifest, null, 2));

  if (supportsMarketplace) {
    const indexDir = path.join(marketplaceDir, '.agents', 'plugins');
    fs.mkdirSync(indexDir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts', 'codex-marketplace.json'), path.join(indexDir, 'marketplace.json'));
    const pluginManifest = JSON.parse(fs.readFileSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'), 'utf8'));
    registerCodexMarketplace(codexCli, cliOptions, marketplaceDir, pluginManifest);
  } else {
    console.warn('[Codex] Install a CLI with plugin marketplace support to enable the sidebar entry.');
  }
  if (codexCli) {
    try {
      execFileSync(codexCli, ['mcp', 'remove', PLUGIN_NAME], { ...cliOptions, stdio: 'ignore' });
    } catch {
      // The first install has no global MCP registration to remove.
    }
    execFileSync(
      codexCli,
      ['mcp', 'add', PLUGIN_NAME, '--env', `PAPER_PILOT_DATA_DIR=${dataDir}`, '--', process.execPath, serverPath],
      cliOptions,
    );
    console.log(`[Codex] Registered MCP server '${PLUGIN_NAME}' via Codex CLI (${codexCli})`);
  } else {
    const cfgPath = upsertCodexConfigToml(codexHome, serverPath, dataDir);
    console.log(`[Codex] Registered MCP server '${PLUGIN_NAME}' in ${cfgPath}`);
  }
  if (supportsMarketplace && legacyPluginDir !== pluginDir) {
    fs.rmSync(legacyPluginDir, { recursive: true, force: true });
  }
  console.log(`[Codex] Installed plugin bundle to: ${pluginDir}`);
  console.log(`[Codex] Installed skill to: ${skillDir}`);
  console.log(`[Codex] Data directory: ${dataDir}`);
}

const opts = parseArgs(process.argv.slice(2));
ensureBuilt(opts.rebuild);

if (opts.agy) {
  installAntigravity(opts.agyTarget);
}
if (opts.codex) {
  installCodex(opts.codexHome, opts.dataDir);
}
