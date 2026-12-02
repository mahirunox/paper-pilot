#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLUGIN_NAME = 'paper-pilot';
const argv = process.argv.slice(2);
const codexHomeIndex = argv.indexOf('--codex-home');
const removeCodex = argv.includes('--codex') || argv.includes('--all') || codexHomeIndex >= 0;
const removeAgy = argv.includes('--agy') || argv.includes('--all') || !removeCodex;
const purgeData = argv.includes('--purge-data');

if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Usage: node scripts/uninstall.mjs [--agy | --codex | --all] [--codex-home <dir>] [--purge-data]`);
  process.exit(0);
}
const customCodexHome = codexHomeIndex >= 0 ? argv[codexHomeIndex + 1] : undefined;
if (codexHomeIndex >= 0 && (!customCodexHome || customCodexHome.startsWith('--'))) {
  throw new Error('--codex-home requires a directory.');
}
const codexHome = path.resolve(customCodexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));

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
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], { encoding: 'utf8' });
  return probe.status === 0 && probe.stdout.trim() ? probe.stdout.trim().split(/\r?\n/)[0] : null;
}

if (removeAgy) {
  const agyDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
  if (fs.existsSync(agyDir)) {
    fs.rmSync(agyDir, { recursive: true, force: true });
    console.log(`[Antigravity] Removed plugin directory: ${agyDir}`);
  } else {
    console.log(`[Antigravity] Plugin directory not found: ${agyDir}`);
  }
}

if (removeCodex) {
  const cli = findCodexCli();
  const cliOptions = { env: { ...process.env, CODEX_HOME: codexHome }, stdio: 'inherit' };
  const marketplaceDir = path.join(codexHome, 'local-marketplaces', 'paperpilot-local');
  const cfgPath = path.join(codexHome, 'config.toml');
  const config = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
  if (fs.existsSync(marketplaceDir) || /^\[(?:marketplaces\.(?:"paperpilot-local"|paperpilot-local)|plugins\."paper-pilot@paperpilot-local")\]/m.test(config)) {
    if (!cli) throw new Error('Codex CLI is required to unregister the Paper Pilot plugin.');
    try {
      execFileSync(cli, ['plugin', 'remove', 'paper-pilot@paperpilot-local'], cliOptions);
    } catch {
      // Continue cleanup if the host has already removed the plugin.
    }
    try {
      execFileSync(cli, ['plugin', 'marketplace', 'remove', 'paperpilot-local'], cliOptions);
    } catch {
      // Continue cleanup if the marketplace is already absent.
    }
    fs.rmSync(marketplaceDir, { recursive: true, force: true });
  }
  if (cli) {
    try {
      execFileSync(cli, ['mcp', 'remove', PLUGIN_NAME], cliOptions);
    } catch {
      // ignore if absent
    }
  } else {
    if (fs.existsSync(cfgPath)) {
      const next = config.replace(/\n?\[mcp_servers\.(?:"paper-pilot"|paper-pilot)(?:\.env)?\][\s\S]*?(?=\n\[|$)/g, '');
      fs.writeFileSync(cfgPath, next.trimEnd() + '\n', 'utf8');
    }
  }
  for (const dir of [
    path.join(codexHome, 'plugins', PLUGIN_NAME),
    path.join(codexHome, 'skills', PLUGIN_NAME),
  ]) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      console.log(`[Codex] Removed: ${dir}`);
    }
  }
}

if (purgeData) {
  for (const d of [
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_NAME),
    path.join(os.homedir(), '.gemini', 'config', 'plugin-data', PLUGIN_NAME),
    path.join(codexHome, 'plugin-data', PLUGIN_NAME),
  ]) {
    if (fs.existsSync(d)) {
      fs.rmSync(d, { recursive: true, force: true });
      console.log(`Purged data directory: ${d}`);
    }
  }
} else {
  console.log('Reading data and settings preserved (pass --purge-data to delete).');
}
