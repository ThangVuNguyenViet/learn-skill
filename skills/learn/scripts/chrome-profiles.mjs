#!/usr/bin/env node
// List Chrome profiles and whether the Playwright Extension is installed in each.
// Usage: node chrome-profiles.mjs [--json]
// Also imported by browser.mjs: listChromeProfiles(), resolveChromeProfile().
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLAYWRIGHT_EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';

export function chromeUserDataDir() {
  return process.env.LEARN_CHROME_USER_DATA_DIR
    || join(process.env.HOME || homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
}

export function listChromeProfiles(userDataDir = chromeUserDataDir()) {
  let cache = {};
  try {
    cache = JSON.parse(readFileSync(join(userDataDir, 'Local State'), 'utf8')).profile?.info_cache ?? {};
  } catch {}
  return Object.entries(cache).map(([dir, info]) => ({
    dir,
    name: info.name ?? dir,
    email: info.user_name || '',
    hasPlaywrightExtension: existsSync(join(userDataDir, dir, 'Extensions', PLAYWRIGHT_EXTENSION_ID)),
  }));
}

// Safe file-name suffix for per-profile files ("Profile 1" -> "Profile_1").
export const profileSlug = (dir) => dir.replace(/[^A-Za-z0-9._-]/g, '_');

// Precedence: explicit --chrome-profile, LEARN_CHROME_PROFILE, ~/.learn-skill/chrome-profile.
// With none set: the only profile that has the extension, else an error listing the candidates.
export function resolveChromeProfile({ explicit, learnHome }) {
  const profiles = listChromeProfiles();
  const saved = (() => {
    try { return readFileSync(join(learnHome, 'chrome-profile'), 'utf8').trim(); } catch { return ''; }
  })();
  const wanted = explicit || process.env.LEARN_CHROME_PROFILE || saved;
  const match = (key) => profiles.find((p) => p.dir === key || p.name === key);
  if (wanted) {
    const p = match(wanted);
    if (!p) return { error: 'CHROME_PROFILE_NOT_FOUND', message: `No Chrome profile "${wanted}".`, profiles };
    if (!p.hasPlaywrightExtension) return { error: 'EXTENSION_NOT_INSTALLED', message: `Playwright Extension is not installed in Chrome profile "${p.name}" (${p.dir}).`, profiles };
    return { profile: p };
  }
  const withExt = profiles.filter((p) => p.hasPlaywrightExtension);
  if (withExt.length === 1) return { profile: withExt[0] };
  if (withExt.length === 0) return { error: 'EXTENSION_NOT_INSTALLED', message: 'Playwright Extension is not installed in any Chrome profile.', profiles };
  return { error: 'CHROME_PROFILE_REQUIRED', message: 'Several Chrome profiles have the Playwright Extension; choose one.', profiles };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const profiles = listChromeProfiles();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(profiles, null, 2));
  } else {
    for (const p of profiles) {
      console.log(`${p.dir}\t${p.name}${p.email ? ` <${p.email}>` : ''}\textension: ${p.hasPlaywrightExtension ? 'yes' : 'no'}`);
    }
  }
}
