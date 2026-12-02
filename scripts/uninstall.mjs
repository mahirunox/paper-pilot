#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLUGIN_NAME = 'paper-pilot';
const argv = process.argv.slice(2);
const removeAgy = argv.includes('--agy') || argv.includes('--all') || (!argv.includes('--codex'));
const removeCodex = argv.includes('--codex') || argv.includes('--all');
const purgeData = argv.includes('--purge-data');
const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Usage: node scripts/uninstall.mjs [--agy | --codex | --all] [--purge-data]`);
  process.exit(0);
}

function findCodexCli() {
  const candidates = [];
  if (process.env.CODEX_CLI_PATH) candidates.push(process.env.CODEX_CLI_PATH);
  if (process.platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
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
  const marketplaceDir = path.join(codexHome, 'local-marketplaces', 'paperpilot-local');
  if (fs.existsSync(marketplaceDir)) {
    if (!cli) throw new Error('Codex CLI is required to unregister the Paper Pilot plugin.');
    execFileSync(cli, ['plugin', 'remove', 'paper-pilot@paperpilot-local'], { stdio: 'inherit' });
    execFileSync(cli, ['plugin', 'marketplace', 'remove', 'paperpilot-local'], { stdio: 'inherit' });
    fs.rmSync(marketplaceDir, { recursive: true, force: true });
  }
  if (cli) {
    try {
      execFileSync(cli, ['mcp', 'remove', PLUGIN_NAME], { stdio: 'inherit' });
    } catch {
      // ignore if absent
    }
  } else {
    const cfgPath = path.join(codexHome, 'config.toml');
    if (fs.existsSync(cfgPath)) {
      const next = fs
        .readFileSync(cfgPath, 'utf8')
        .replace(/\n?\[mcp_servers\.(?:"paper-pilot"|paper-pilot)(?:\.env)?\][\s\S]*?(?=\n\[|$)/g, '');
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
