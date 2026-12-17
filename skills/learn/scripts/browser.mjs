#!/usr/bin/env node
// Start, stop, or capture domain session state for a workflow's Playwright CLI session.
// Usage: node browser.mjs <workflow> start [start-url] | stop | save-session <origin> [--profile=personal|client-zero-storage] [--chrome-profile=<dir or name>] [--account=<name>]
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { profileSlug, resolveChromeProfile } from './chrome-profiles.mjs';

const { values, positionals } = parseArgs({
  options: {
    profile: { type: 'string', default: 'personal' },
    'chrome-profile': { type: 'string' },
    account: { type: 'string' },
  },
  allowPositionals: true,
});

if (values.profile !== 'personal' && values.profile !== 'client-zero-storage') {
  console.error(JSON.stringify({
    ok: false,
    status: 'INVALID_PROFILE',
    code: 'INVALID_PROFILE',
    message: `Invalid profile "${values.profile}". Expected "personal" or "client-zero-storage".`,
  }));
  process.exit(2);
}

const [workflow, action, target] = positionals;
if (!workflow || !['start', 'stop', 'save-session'].includes(action)) {
  console.error('usage: node browser.mjs <workflow> start [start-url] | stop | save-session <origin> [--profile=personal|client-zero-storage]');
  process.exit(2);
}

if (action === 'save-session' && values.profile === 'client-zero-storage') {
  console.error(JSON.stringify({
    ok: false,
    status: 'PROFILE_FORBIDDEN',
    code: 'PROFILE_FORBIDDEN',
    message: 'Session capture is forbidden under client-zero-storage profile',
  }));
  process.exit(2);
}

process.umask(0o077);
const learnHome = process.env.LEARN_SKILL_HOME || join(process.env.HOME || homedir(), '.learn-skill');
const runsDir = join(learnHome, 'runs');
const runDir = join(runsDir, workflow);
mkdirSync(learnHome, { recursive: true, mode: 0o700 });
chmodSync(learnHome, 0o700);
mkdirSync(runsDir, { recursive: true, mode: 0o700 });
chmodSync(runsDir, 0o700);
mkdirSync(runDir, { recursive: true, mode: 0o700 });
chmodSync(runDir, 0o700);

// Chrome profile: the connect page must open in the profile that has the extension, and the
// extension's token is per profile. Own-window fallback does not need one.
let chromeProfile;
if (action === 'start') {
  const resolved = resolveChromeProfile({ explicit: values['chrome-profile'], learnHome });
  if (resolved.error === 'CHROME_PROFILE_REQUIRED' || resolved.error === 'CHROME_PROFILE_NOT_FOUND') {
    console.error(JSON.stringify({ ok: false, status: resolved.error, code: resolved.error, message: resolved.message, profiles: resolved.profiles }));
    process.exit(2);
  }
  chromeProfile = resolved.profile; // undefined when the extension is missing: falls back to own-window
  if (chromeProfile) process.env.PLAYWRIGHT_MCP_PROFILE_DIR_NAME = chromeProfile.dir;
}

const tokenFile = join(learnHome, '.extension-token');
const profileTokenFile = chromeProfile ? join(learnHome, `.extension-token.${profileSlug(chromeProfile.dir)}`) : null;
const legacyTokenFile = join(process.env.HOME || homedir(), '.claude', 'workflow-runs', '.extension-token');
if (profileTokenFile && existsSync(profileTokenFile)) {
  process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = readFileSync(profileTokenFile, 'utf8').trim();
} else if (existsSync(tokenFile)) {
  process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = readFileSync(tokenFile, 'utf8').trim();
} else if (existsSync(legacyTokenFile)) {
  process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = readFileSync(legacyTokenFile, 'utf8').trim();
}

const pw = (...args) =>
  execFileSync('npx', ['-y', 'playwright@1.64.1', 'cli', `-s=${workflow}`, ...args], {
    encoding: 'utf8',
    cwd: runDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

if (action === 'stop') {
  try { pw('detach'); } catch {}
  try { pw('close'); } catch {}
  process.exit(0);
}

if (action === 'save-session') {
  if (!target) {
    console.error('usage: node browser.mjs <workflow> save-session <origin>');
    process.exit(2);
  }
  let targetOrigin;
  try {
    targetOrigin = new URL(target).origin;
  } catch {
    console.error(`Invalid origin URL "${target}" (expected full origin like https://example.com)`);
    process.exit(2);
  }
  const tmpState = join(runDir, '.tmp-storage-state.json');
  try {
    writeFileSync(tmpState, '', { mode: 0o600 });
    chmodSync(tmpState, 0o600);
    pw('state-save', tmpState);
    if (existsSync(tmpState)) chmodSync(tmpState, 0o600);
    const storageState = JSON.parse(readFileSync(tmpState, 'utf8'));
    const { filterStorageStateForOrigin, updateVault } = await import('./session-vault.mjs');
    const filteredState = filterStorageStateForOrigin(storageState, targetOrigin);
    const { path } = updateVault(targetOrigin, (current) => ({
      ...current,
      origin: targetOrigin,
      storageState: filteredState,
      lastVerifiedAt: new Date().toISOString(),
    }), { profile: values.profile, learnSkillHome: learnHome, account: values.account });
    chmodSync(path, 0o600);
    console.log(JSON.stringify({ ok: true, origin: targetOrigin, vaultPath: path, ...(values.account ? { account: values.account } : {}) }));
  } finally {
    if (existsSync(tmpState)) rmSync(tmpState, { force: true });
  }
  process.exit(0);
}

try {
  execFileSync('npx', ['-y', 'playwright@1.64.1', 'cli', `-s=${workflow}`, 'attach', '--extension=chrome'], {
    cwd: runDir,
    stdio: 'ignore',
    timeout: 60000,
  });
  if (target) pw('goto', target);
  console.log(chromeProfile ? `attached (Chrome profile: ${chromeProfile.name})` : 'attached');
} catch {
  pw('open', '--headed', '--persistent', '--profile', join(runDir, 'profile'), ...(target ? [target] : []));
  console.log('own-window');
}
