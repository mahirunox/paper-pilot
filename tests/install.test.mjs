import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN_ID = 'paper-pilot@paperpilot-local';

function withIsolatedHome(run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'paper-pilot-install-')));
  try {
    const home = path.join(root, 'home');
    const codexHome = path.join(root, 'codex');
    const dataDir = path.join(root, 'data');
    const temp = path.join(root, 'tmp');
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(home, '.codex'),
      PAPER_PILOT_DATA_DIR: dataDir,
      XDG_CACHE_HOME: path.join(home, 'cache'),
      XDG_CONFIG_HOME: path.join(home, 'config'),
      XDG_DATA_HOME: path.join(home, 'data'),
      XDG_STATE_HOME: path.join(home, 'state'),
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
    };
    for (const dir of [home, codexHome, env.CODEX_HOME, temp]) fs.mkdirSync(dir, { recursive: true });
    const spawn = (cmd, args, envPatch) => spawnSync(cmd, args, {
      cwd: root, env: { ...env, ...envPatch }, encoding: 'utf8', timeout: 30_000,
    });
    const checked = (cmd, args, envPatch) => {
      const result = spawn(cmd, args, envPatch);
      assert.equal(result.status, 0, [cmd, ...args, result.error, result.stdout, result.stderr].join('\n'));
      return result.stdout;
    };
    const script = (name, args, envPatch) => checked(process.execPath, [path.join(ROOT, 'scripts', name), ...args], envPatch);
    return run({ root, home, env, codexHome, dataDir, spawn, checked, script });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function findCodexCli(spawn) {
  const candidates = [process.env.CODEX_CLI_PATH];
  if (process.platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
    candidates.push('/Applications/Codex.app/Contents/Resources/codex');
  }
  const probe = spawn(process.platform === 'win32' ? 'where' : 'which', ['codex']);
  if (probe.status === 0) candidates.push(probe.stdout.trim().split(/\r?\n/)[0]);
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

test('Antigravity installation copies the built App to a custom target', () => {
  withIsolatedHome(({ root, home, script }) => {
    const target = path.join(root, 'agy');
    script('install.mjs', ['--agy', '--target', target]);
    const read = (name) => fs.readFileSync(path.join(target, name));
    for (const name of ['plugin.json', 'mcp_config.json', 'dist/server.mjs', 'dist/index.html', 'skills/paper-pilot/SKILL.md']) {
      assert.deepEqual(read(name), fs.readFileSync(path.join(ROOT, name)));
    }
    assert.equal(JSON.parse(read('plugin.json')).version, '0.1.1');
    assert.equal(fs.existsSync(path.join(home, '.gemini')), false);
  });
});

test('Codex marketplace installs twice and removes cleanly from a temporary home', (t) => {
  withIsolatedHome(({ root, home, env, codexHome, dataDir, spawn, checked, script }) => {
    const cli = findCodexCli(spawn);
    const cliEnv = { CODEX_HOME: codexHome, CODEX_CLI_PATH: cli };
    if (!cli || spawn(cli, ['plugin', 'marketplace', 'add', '--help'], cliEnv).status !== 0) {
      t.skip('Codex CLI with marketplace support is unavailable');
      return;
    }
    const runCli = (...args) => checked(cli, args, cliEnv);
    const install = () => script('install.mjs', ['--codex', '--codex-home', codexHome, '--data-dir', dataDir], { CODEX_CLI_PATH: cli });
    const uninstall = () => script('uninstall.mjs', ['--codex', '--codex-home', path.relative(root, codexHome)], { CODEX_CLI_PATH: cli });
    const legacyDir = path.join(codexHome, 'plugins', 'paper-pilot');
    const marketplaceDir = path.join(codexHome, 'local-marketplaces', 'paperpilot-local');
    const pluginDir = path.join(marketplaceDir, 'plugins', 'paper-pilot');
    const cacheDir = path.join(codexHome, 'plugins', 'cache', 'paperpilot-local', 'paper-pilot', '0.1.1');
    const skillDir = path.join(codexHome, 'skills', 'paper-pilot');
    const configPath = path.join(codexHome, 'config.toml');
    const otherConfig = '[mcp_servers.unrelated]\ncommand = "unrelated-server"\n';
    fs.writeFileSync(configPath, otherConfig);
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'legacy'), 'stale direct-install bundle');

    // A command that ignores --codex-home would find and modify these decoy registrations.
    const decoyConfig = path.join(env.CODEX_HOME, 'config.toml');
    const decoyContent = '[mcp_servers.paper-pilot]\ncommand = "decoy-server"\n';
    fs.writeFileSync(decoyConfig, decoyContent);
    const agyData = path.join(home, '.gemini', 'antigravity', 'plugin_data', 'paper-pilot');
    const agyInstall = path.join(home, '.gemini', 'config', 'plugins', 'paper-pilot');
    for (const dir of [agyData, agyInstall]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'sentinel'), 'keep');
    }

    // Also verify smooth migration when paperpilot-local was previously registered from a different path.
    const oldMarketplace = path.join(root, 'old-marketplace');
    fs.mkdirSync(path.join(oldMarketplace, '.agents', 'plugins'), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, 'scripts', 'codex-marketplace.json'),
      path.join(oldMarketplace, '.agents', 'plugins', 'marketplace.json'),
    );
    fs.mkdirSync(path.join(oldMarketplace, 'plugins', 'paper-pilot', '.codex-plugin'), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, '.codex-plugin', 'plugin.json'),
      path.join(oldMarketplace, 'plugins', 'paper-pilot', '.codex-plugin', 'plugin.json'),
    );
    runCli('plugin', 'marketplace', 'add', oldMarketplace);
    install();
    assert.equal(fs.existsSync(legacyDir), false);
    const dataFile = path.join(dataDir, 'reading-data');
    fs.writeFileSync(dataFile, 'keep');
    install();

    const { installed } = JSON.parse(runCli('plugin', 'list', '--marketplace', 'paperpilot-local', '--json'));
    const plugins = installed.filter((entry) => entry.pluginId === PLUGIN_ID);
    assert.equal(plugins.length, 1);
    assert.equal(plugins[0].version, '0.1.1');
    assert.equal(plugins[0].enabled, true);
    const manifest = JSON.parse(fs.readFileSync(path.join(cacheDir, '.mcp.json'), 'utf8'));
    const bundled = manifest.mcpServers['paper-pilot'];
    assert.equal(bundled.env.PAPER_PILOT_DATA_DIR, dataDir);
    assert.equal(fs.realpathSync(bundled.args[0]), fs.realpathSync(path.join(pluginDir, 'dist', 'server.mjs')));
    const servers = JSON.parse(runCli('mcp', 'list', '--json')).filter((entry) => entry.name === 'paper-pilot');
    assert.equal(servers.length, 1);
    assert.equal(servers[0].enabled, true);
    assert.deepEqual(servers[0].transport.args, bundled.args);
    assert.equal(servers[0].transport.env.PAPER_PILOT_DATA_DIR, dataDir);

    const assertRemoved = () => {
      for (const dir of [legacyDir, marketplaceDir, cacheDir, skillDir]) {
        assert.equal(fs.existsSync(dir), false, dir);
      }
      const config = fs.readFileSync(configPath, 'utf8');
      assert.doesNotMatch(config, /paper-pilot|paperpilot-local/);
      assert.ok(config.includes(otherConfig.trim()));
      assert.equal(fs.readFileSync(decoyConfig, 'utf8'), decoyContent);
      assert.equal(fs.readFileSync(dataFile, 'utf8'), 'keep');
      for (const dir of [agyData, agyInstall]) assert.equal(fs.readFileSync(path.join(dir, 'sentinel'), 'utf8'), 'keep');
    };
    uninstall();
    assertRemoved();
    uninstall();
    assertRemoved();

    install();
    runCli('plugin', 'remove', PLUGIN_ID);
    runCli('plugin', 'marketplace', 'remove', 'paperpilot-local');
    assert.equal(fs.existsSync(marketplaceDir), true);
    script('uninstall.mjs', ['--codex'], cliEnv);
    assertRemoved();
  });
});
