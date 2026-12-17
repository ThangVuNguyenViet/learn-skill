import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export class ProfileForbiddenError extends Error {
  constructor(message = 'Session vault access is forbidden under client-zero-storage profile') {
    super(message);
    this.name = 'ProfileForbiddenError';
    this.code = 'PROFILE_FORBIDDEN';
  }
}

export function assertVaultAllowed(opts = {}) {
  if (opts.profile === 'client-zero-storage') {
    throw new ProfileForbiddenError();
  }
}

export function getLearnSkillHome(opts = {}) {
  if (opts.learnSkillHome) return opts.learnSkillHome;
  if (process.env.LEARN_SKILL_HOME) return process.env.LEARN_SKILL_HOME;
  const home = opts.homeDir || process.env.HOME || homedir();
  return join(home, '.learn-skill');
}

export function getSessionsDir(opts = {}) {
  if (opts.sessionsDir) return opts.sessionsDir;
  return join(getLearnSkillHome(opts), 'sessions');
}

export function normalizeOrigin(originOrUrl) {
  const u = new URL(originOrUrl);
  return u.origin;
}

export function getOriginSlug(originOrUrl) {
  const u = new URL(originOrUrl);
  const scheme = u.protocol.replace(':', '').toLowerCase();
  const host = u.host.toLowerCase().replace(/[^a-z0-9.-]+/g, '-');
  return `${scheme}-${host}`;
}

// A named account keeps its own session for the same site, so one person can hold several logins
// (two X accounts) and switch by name. No name means the site's single default session, as before.
export function getAccount(opts = {}) {
  const account = opts.account ?? process.env.LEARN_SKILL_ACCOUNT;
  if (!account) return undefined;
  if (!/^[a-z0-9_.-]{1,40}$/i.test(account)) {
    throw new Error(`Invalid account name "${account}" (letters, digits, _ . - only, up to 40)`);
  }
  return account.toLowerCase();
}

export function getVaultPath(originOrUrl, opts = {}) {
  const account = getAccount(opts);
  return join(getSessionsDir(opts), `${getOriginSlug(originOrUrl)}${account ? `@${account}` : ''}.json`);
}

// Names of the accounts saved for a site (the default session is not listed).
export function listVaultAccounts(originOrUrl, opts = {}) {
  assertVaultAllowed(opts);
  const dir = getSessionsDir(opts);
  if (!existsSync(dir)) return [];
  const prefix = `${getOriginSlug(originOrUrl)}@`;
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => f.slice(prefix.length, -'.json'.length))
    .sort();
}

export function readVault(originOrUrl, opts = {}) {
  assertVaultAllowed(opts);
  const filePath = getVaultPath(originOrUrl, opts);
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function writeVault(originOrUrl, record, opts = {}) {
  assertVaultAllowed(opts);
  const learnHome = getLearnSkillHome(opts);
  const sessionsDir = getSessionsDir(opts);
  mkdirSync(learnHome, { recursive: true, mode: 0o700 });
  chmodSync(learnHome, 0o700);
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  chmodSync(sessionsDir, 0o700);

  const origin = normalizeOrigin(originOrUrl);
  const normalized = {
    origin,
    originSlug: getOriginSlug(origin),
    ...(getAccount(opts) ? { account: getAccount(opts) } : {}),
    storageState: {
      cookies: record?.storageState?.cookies ?? [],
      origins: record?.storageState?.origins ?? [],
    },
    ...(record?.refreshRecipe ? { refreshRecipe: record.refreshRecipe } : {}),
    lastVerifiedAt: record?.lastVerifiedAt ?? new Date().toISOString(),
  };

  const filePath = getVaultPath(origin, opts);
  writeFileSync(filePath, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600 });
  chmodSync(filePath, 0o600);
  return { path: filePath, record: normalized };
}

export function updateVault(originOrUrl, updater, opts = {}) {
  assertVaultAllowed(opts);
  const origin = normalizeOrigin(originOrUrl);
  const current = readVault(origin, opts) ?? {
    origin,
    originSlug: getOriginSlug(origin),
    storageState: { cookies: [], origins: [] },
  };
  const next = typeof updater === 'function' ? updater(structuredClone(current)) : { ...current, ...updater };
  return writeVault(origin, next, opts);
}

export function deleteVault(originOrUrl, opts = {}) {
  assertVaultAllowed(opts);
  const filePath = getVaultPath(originOrUrl, opts);
  if (existsSync(filePath)) rmSync(filePath);
}

export function domainMatches(cookieDomain, hostname) {
  if (!cookieDomain) return false;
  const cleanCookie = cookieDomain.replace(/^\./, '').toLowerCase();
  const cleanHost = hostname.toLowerCase();
  if (cleanHost === cleanCookie) return true;
  if (cookieDomain.startsWith('.')) {
    return cleanHost.endsWith(`.${cleanCookie}`);
  }
  return false;
}

export function filterStorageStateForOrigin(storageState, originOrUrl) {
  const u = new URL(originOrUrl);
  const targetOrigin = u.origin;
  const targetHost = u.hostname;
  const cookies = (storageState?.cookies ?? []).filter((c) => {
    if (!c?.name || !c?.domain) return false;
    return domainMatches(c.domain, targetHost);
  });
  const origins = (storageState?.origins ?? []).filter((o) => {
    if (!o?.origin) return false;
    try {
      return new URL(o.origin).origin === targetOrigin;
    } catch {
      return false;
    }
  });
  return { cookies, origins };
}

function pathMatches(cookiePath = '/', reqPath = '/') {
  if (cookiePath === '/') return true;
  if (reqPath === cookiePath) return true;
  if (!reqPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/';
}

export function cookiesForUrl(vaultRecord, targetUrl, nowMs = Date.now()) {
  const u = new URL(targetUrl);
  const isHttps = u.protocol === 'https:';
  const all = vaultRecord?.storageState?.cookies ?? [];
  const matched = all.filter((c) => {
    if (!c?.name) return false;
    if (c.secure && !isHttps) return false;
    if (c.expires !== undefined && c.expires !== -1 && c.expires * 1000 <= nowMs) return false;
    if (!domainMatches(c.domain || u.hostname, u.hostname)) return false;
    if (!pathMatches(c.path || '/', u.pathname || '/')) return false;
    return true;
  });
  const header = matched.map((c) => `${c.name}=${c.value}`).join('; ');
  return { cookies: matched, header };
}

export function getStorageValue(vaultRecord, originOrUrl, key) {
  const origin = normalizeOrigin(originOrUrl);
  const entry = (vaultRecord?.storageState?.origins ?? []).find((o) => o.origin === origin);
  const item = entry?.localStorage?.find((kv) => kv.name === key);
  return item?.value;
}

export function setStorageValue(vaultRecord, originOrUrl, key, value) {
  const origin = normalizeOrigin(originOrUrl);
  if (!vaultRecord.storageState) vaultRecord.storageState = { cookies: [], origins: [] };
  if (!Array.isArray(vaultRecord.storageState.origins)) vaultRecord.storageState.origins = [];
  let entry = vaultRecord.storageState.origins.find((o) => o.origin === origin);
  if (!entry) {
    entry = { origin, localStorage: [] };
    vaultRecord.storageState.origins.push(entry);
  }
  if (!Array.isArray(entry.localStorage)) entry.localStorage = [];
  const existing = entry.localStorage.find((kv) => kv.name === key);
  if (existing) existing.value = String(value);
  else entry.localStorage.push({ name: key, value: String(value) });
  return vaultRecord;
}

export function applySetCookies(vaultRecord, targetUrl, setCookieHeaders = []) {
  if (!setCookieHeaders || !setCookieHeaders.length) return vaultRecord;
  const u = new URL(targetUrl);
  if (!vaultRecord.storageState) vaultRecord.storageState = { cookies: [], origins: [] };
  if (!Array.isArray(vaultRecord.storageState.cookies)) vaultRecord.storageState.cookies = [];
  const cookies = vaultRecord.storageState.cookies;

  for (const raw of setCookieHeaders) {
    const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    const eqIdx = parts[0].indexOf('=');
    if (eqIdx <= 0) continue;
    const name = parts[0].slice(0, eqIdx).trim();
    const value = parts[0].slice(eqIdx + 1).trim();

    const parsed = {
      name,
      value,
      domain: u.hostname,
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: 'Lax',
    };

    for (const attr of parts.slice(1)) {
      const [kRaw, ...vRest] = attr.split('=');
      const k = kRaw.trim().toLowerCase();
      const v = vRest.join('=').trim();
      if (k === 'domain' && v) parsed.domain = v.toLowerCase();
      else if (k === 'path' && v) parsed.path = v;
      else if (k === 'httponly') parsed.httpOnly = true;
      else if (k === 'secure') parsed.secure = true;
      else if (k === 'samesite' && v) parsed.sameSite = v;
      else if (k === 'max-age' && v !== '') {
        const sec = Number(v);
        if (!Number.isNaN(sec)) parsed.expires = sec <= 0 ? 0 : Math.floor(Date.now() / 1000) + sec;
      } else if (k === 'expires' && v) {
        const ms = Date.parse(v);
        if (!Number.isNaN(ms)) parsed.expires = Math.floor(ms / 1000);
      }
    }

    const idx = cookies.findIndex(
      (c) => c.name === parsed.name && (c.domain || '').toLowerCase() === parsed.domain.toLowerCase() && (c.path || '/') === parsed.path
    );
    if (parsed.expires === 0) {
      if (idx !== -1) cookies.splice(idx, 1);
    } else if (idx !== -1) {
      cookies[idx] = parsed;
    } else {
      cookies.push(parsed);
    }
  }
  return vaultRecord;
}
