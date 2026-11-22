#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  applySetCookies,
  assertVaultAllowed,
  cookiesForUrl,
  getStorageValue,
  readVault,
  setStorageValue,
  writeVault,
} from './session-vault.mjs';

const LOGIN_REDIRECT_RE = /\/(login|signin|sign-in|auth\/login|sso|oauth\/authorize)\b/i;

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getByPath(obj, dotPath) {
  if (!obj || !dotPath) return undefined;
  return dotPath.split('.').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj);
}

function extractFromHtml(html, source) {
  if (source.regex) {
    const re = source.regex instanceof RegExp ? source.regex : new RegExp(source.regex, 'i');
    const m = html.match(re);
    return m?.[1] ?? m?.[0];
  }
  if (source.type === 'meta' || source.metaName) {
    const name = escapeRegex(source.metaName || source.name || 'csrf-token');
    const re1 = new RegExp(`<meta[^>]*\\bname=["']${name}["'][^>]*\\bcontent=["']([^"']+)["']`, 'i');
    const re2 = new RegExp(`<meta[^>]*\\bcontent=["']([^"']+)["'][^>]*\\bname=["']${name}["']`, 'i');
    return html.match(re1)?.[1] ?? html.match(re2)?.[1];
  }
  if (source.type === 'input' || source.inputName) {
    const name = escapeRegex(source.inputName || source.name || 'csrf');
    const re1 = new RegExp(`<input[^>]*\\bname=["']${name}["'][^>]*\\bvalue=["']([^"']+)["']`, 'i');
    const re2 = new RegExp(`<input[^>]*\\bvalue=["']([^"']+)["'][^>]*\\bname=["']${name}["']`, 'i');
    return html.match(re1)?.[1] ?? html.match(re2)?.[1];
  }
  return undefined;
}

async function resolveSourceValue(source, { vault, origin, targetUrl, vaultOpts }) {
  if (!source) return { value: undefined, vault };
  if (source.type === 'cookie') {
    const { cookies } = cookiesForUrl(vault, targetUrl);
    const found = cookies.find((c) => c.name === (source.name || source.key));
    return { value: found?.value, vault };
  }
  if (source.type === 'localStorage') {
    const val = getStorageValue(vault, source.origin || origin, source.key || source.name);
    return { value: val, vault };
  }
  if (source.type === 'meta' || source.type === 'input' || source.type === 'html') {
    const fetchUrl = source.url || origin;
    const preHeaders = new Headers({ accept: 'text/html,application/xhtml+xml' });
    if (vault) {
      const { header: cookieHeader } = cookiesForUrl(vault, fetchUrl);
      if (cookieHeader) preHeaders.set('cookie', cookieHeader);
    }
    const preRes = await fetch(fetchUrl, { method: 'GET', headers: preHeaders });
    const setCookies = typeof preRes.headers.getSetCookie === 'function' ? preRes.headers.getSetCookie() : [];
    let nextVault = vault;
    if (setCookies.length) {
      nextVault = structuredClone(vault || { origin, storageState: { cookies: [], origins: [] } });
      applySetCookies(nextVault, fetchUrl, setCookies);
      writeVault(origin, nextVault, vaultOpts);
    }
    if (!preRes.ok) return { value: undefined, vault: nextVault };
    const html = await preRes.text();
    return { value: extractFromHtml(html, source), vault: nextVault };
  }
  return { value: undefined, vault };
}

async function resolveDynamicHeader(spec, ctx) {
  if (!spec) return ctx.vault;
  const sources = Array.isArray(spec.sources) ? spec.sources : [spec.source];
  let currentVault = ctx.vault;
  for (const src of sources) {
    const res = await resolveSourceValue(src, { ...ctx, vault: currentVault });
    currentVault = res.vault;
    if (res.value !== undefined && res.value !== '') {
      const headerName = spec.header || 'x-csrf-token';
      const prefix = spec.prefix ?? '';
      ctx.headers.set(headerName, `${prefix}${res.value}`);
      break;
    }
  }
  return currentVault;
}

function parseResponseBody(rawText, contentType) {
  if (/json/i.test(contentType) || /^\s*[\[{]/.test(rawText)) {
    try {
      return JSON.parse(rawText);
    } catch {
      return rawText;
    }
  }
  return rawText;
}

async function sendWithVault(stepDef, reqSpec, vault, origin, vaultOpts) {
  let currentVault = vault;
  const headers = new Headers(reqSpec.headers || {});
  const sensitiveHeaders = new Set(['cookie', 'authorization']);

  if (stepDef.auth) {
    const authSpec = { header: 'Authorization', prefix: 'Bearer ', ...stepDef.auth };
    sensitiveHeaders.add(authSpec.header.toLowerCase());
    currentVault = await resolveDynamicHeader(authSpec, { vault: currentVault, origin, targetUrl: reqSpec.url, headers, vaultOpts });
  }
  if (stepDef.csrf) {
    const csrfSpec = { header: 'x-csrf-token', ...stepDef.csrf };
    sensitiveHeaders.add(csrfSpec.header.toLowerCase());
    currentVault = await resolveDynamicHeader(csrfSpec, { vault: currentVault, origin, targetUrl: reqSpec.url, headers, vaultOpts });
  }
  if (Array.isArray(stepDef.dynamicHeaders)) {
    for (const dh of stepDef.dynamicHeaders) {
      if (dh) sensitiveHeaders.add((dh.header || 'x-csrf-token').toLowerCase());
      currentVault = await resolveDynamicHeader(dh, { vault: currentVault, origin, targetUrl: reqSpec.url, headers, vaultOpts });
    }
  }

  if (currentVault) {
    const { header: cookieHeader } = cookiesForUrl(currentVault, reqSpec.url);
    if (cookieHeader && !headers.has('cookie')) {
      headers.set('cookie', cookieHeader);
    }
  }

  let body = reqSpec.body;
  if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
    body = JSON.stringify(body);
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
  }

  const initialOrigin = new URL(reqSpec.url).origin;
  let currentUrl = reqSpec.url;
  let currentMethod = reqSpec.method || 'GET';
  let currentBody = body;
  let crossedOrigin = false;
  let res;

  for (let hop = 0; hop < 5; hop++) {
    const hopOrigin = new URL(currentUrl).origin;
    if (hopOrigin !== initialOrigin) {
      crossedOrigin = true;
    }
    const hopHeaders = new Headers(headers);
    if (crossedOrigin) {
      for (const h of sensitiveHeaders) {
        hopHeaders.delete(h);
      }
    } else if (currentVault) {
      const { header: cookieHeader } = cookiesForUrl(currentVault, currentUrl);
      if (cookieHeader && !reqSpec.headers?.cookie && !reqSpec.headers?.Cookie) {
        hopHeaders.set('cookie', cookieHeader);
      }
    }
    res = await fetch(currentUrl, {
      method: currentMethod,
      headers: hopHeaders,
      body: currentBody,
      redirect: 'manual',
    });

    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (setCookies.length && currentVault && !crossedOrigin) {
      currentVault = structuredClone(currentVault);
      applySetCookies(currentVault, currentUrl, setCookies);
      writeVault(origin, currentVault, vaultOpts);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) break;
      const nextUrl = new URL(location, currentUrl).toString();
      if (LOGIN_REDIRECT_RE.test(nextUrl)) {
        return { res, rawText: '', parsed: null, loginRedirect: nextUrl, vault: currentVault };
      }
      if (new URL(nextUrl).origin !== initialOrigin) {
        crossedOrigin = true;
        for (const h of sensitiveHeaders) {
          headers.delete(h);
        }
      }
      currentUrl = nextUrl;
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      continue;
    }
    break;
  }

  const rawText = await res.text();
  const parsed = parseResponseBody(rawText, res.headers.get('content-type') || '');
  return { res, rawText, parsed, loginRedirect: null, vault: currentVault };
}

async function tryRefreshSession(refreshRecipe, vault, origin, vaultOpts) {
  const refreshUrl = new URL(refreshRecipe.url, origin).toString();
  const headers = new Headers(refreshRecipe.headers || {});
  if (vault) {
    const { header: cookieHeader } = cookiesForUrl(vault, refreshUrl);
    if (cookieHeader && !headers.has('cookie')) {
      headers.set('cookie', cookieHeader);
    }
  }

  let body = refreshRecipe.body ? structuredClone(refreshRecipe.body) : undefined;
  if (refreshRecipe.tokenSource && vault) {
    const src = refreshRecipe.tokenSource;
    const tokenVal = src.type === 'cookie'
      ? cookiesForUrl(vault, refreshUrl).cookies.find((c) => c.name === (src.name || src.key))?.value
      : getStorageValue(vault, src.origin || origin, src.key || src.name);
    if (tokenVal) {
      if (src.header) {
        headers.set(src.header, `${src.prefix ?? ''}${tokenVal}`);
      } else if (src.bodyField) {
        body = { ...(typeof body === 'object' && body ? body : {}), [src.bodyField]: tokenVal };
      }
    }
  }

  if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Uint8Array)) {
    body = JSON.stringify(body);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  }

  let res;
  try {
    res = await fetch(refreshUrl, {
      method: refreshRecipe.method || 'POST',
      headers,
      body,
    });
  } catch {
    return { ok: false, vault };
  }

  if (!res.ok) {
    return { ok: false, vault };
  }

  const nextVault = structuredClone(vault || { origin, storageState: { cookies: [], origins: [] } });
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (setCookies.length) {
    applySetCookies(nextVault, refreshUrl, setCookies);
  }

  const rawText = await res.text();
  const parsed = parseResponseBody(rawText, res.headers.get('content-type') || '');
  if (refreshRecipe.tokenTarget && parsed && typeof parsed === 'object') {
    const target = refreshRecipe.tokenTarget;
    const newToken = getByPath(parsed, target.jsonPath || target.key);
    if (newToken !== undefined) {
      setStorageValue(nextVault, target.origin || origin, target.key, newToken);
    }
  }

  nextVault.lastVerifiedAt = new Date().toISOString();
  writeVault(origin, nextVault, vaultOpts);
  return { ok: true, vault: nextVault };
}

function authRequiredResult(origin, httpStatus, reason) {
  return {
    ok: false,
    tier: 0,
    status: 'AUTH_REQUIRED',
    code: 'AUTH_REQUIRED',
    httpStatus,
    origin,
    reason,
    message: `Session expired for ${origin}. Sign in via Chrome, re-capture storageState into the domain vault, and retry.`,
  };
}

export async function executeHttpStep(stepDef, inputs = {}, opts = {}) {
  const profile = opts.profile ?? 'personal';
  if (profile !== 'personal' && profile !== 'client-zero-storage') {
    throw new Error(`Invalid profile "${profile}". Expected "personal" or "client-zero-storage".`);
  }
  assertVaultAllowed({ ...opts, profile });

  const reqSpec = typeof stepDef.request === 'function'
    ? await stepDef.request(inputs)
    : { ...stepDef.request };

  if (!reqSpec?.url) {
    throw new Error('Tier 0 HTTP step must provide request.url');
  }

  if (reqSpec.query && typeof reqSpec.query === 'object') {
    const u = new URL(reqSpec.url);
    for (const [k, v] of Object.entries(reqSpec.query)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    reqSpec.url = u.toString();
  }

  const origin = opts.origin || stepDef.origin || new URL(reqSpec.url).origin;
  const vaultOpts = {
    profile: opts.profile || 'personal',
    homeDir: opts.homeDir,
    learnSkillHome: opts.learnSkillHome,
    sessionsDir: opts.sessionsDir,
  };
  let vault = readVault(origin, vaultOpts);

  let attempt = await sendWithVault(stepDef, reqSpec, vault, origin, vaultOpts);
  vault = attempt.vault;
  let refreshed = false;

  const isAuthFail = (a) =>
    Boolean(a.loginRedirect) ||
    a.res.status === 401 ||
    (typeof stepDef.isAuthFailure === 'function' && stepDef.isAuthFailure(a.res, a.parsed));

  if (isAuthFail(attempt)) {
    const refreshRecipe = vault?.refreshRecipe || stepDef.refreshRecipe;
    if (!refreshRecipe) {
      return authRequiredResult(origin, attempt.res.status, 'no_refresh_recipe');
    }
    const refreshRes = await tryRefreshSession(refreshRecipe, vault, origin, vaultOpts);
    if (!refreshRes.ok) {
      return authRequiredResult(origin, attempt.res.status, 'refresh_failed');
    }
    vault = refreshRes.vault;
    refreshed = true;
    attempt = await sendWithVault(stepDef, reqSpec, vault, origin, vaultOpts);
    if (isAuthFail(attempt)) {
      return authRequiredResult(origin, attempt.res.status, 'refresh_retry_failed');
    }
  }

  const isBotBlock =
    attempt.res.status === 403 ||
    Boolean(attempt.res.headers.get('cf-mitigated')) ||
    (typeof stepDef.isBotBlock === 'function' && stepDef.isBotBlock(attempt.res, attempt.parsed));

  if (isBotBlock) {
    return {
      ok: false,
      tier: 0,
      httpStatus: attempt.res.status,
      status: 'BOT_BLOCKED',
      code: 'BOT_BLOCKED',
      origin,
      data: attempt.parsed,
    };
  }

  if (!attempt.res.ok) {
    return {
      ok: false,
      tier: 0,
      httpStatus: attempt.res.status,
      status: 'HTTP_ERROR',
      origin,
      data: attempt.parsed,
    };
  }

  let data;
  try {
    data = typeof stepDef.parse === 'function'
      ? await stepDef.parse(attempt.res, attempt.parsed, inputs)
      : attempt.parsed;

    if (typeof stepDef.check === 'function') {
      await stepDef.check(data, inputs);
    }
  } catch (err) {
    return {
      ok: false,
      tier: 0,
      httpStatus: attempt.res.status,
      status: 'CHECK_FAILED',
      code: 'CHECK_FAILED',
      origin,
      error: err?.message || String(err),
    };
  }

  return {
    ok: true,
    tier: 0,
    refreshed,
    httpStatus: attempt.res.status,
    origin,
    data,
  };
}

const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const { values, positionals } = parseArgs({
    options: {
      profile: { type: 'string', default: 'personal' },
      origin: { type: 'string' },
    },
    allowPositionals: true,
  });
  const [stepFile, inputsJson = '{}'] = positionals;
  if (!stepFile) {
    console.error('usage: node http-step.mjs <step.mjs> [inputs-json] [--profile=personal|client-zero-storage] [--origin=<url>]');
    process.exit(2);
  }
  if (values.profile !== 'personal' && values.profile !== 'client-zero-storage') {
    process.stdout.write(JSON.stringify({
      ok: false,
      status: 'INVALID_PROFILE',
      code: 'INVALID_PROFILE',
      message: `Invalid profile "${values.profile}". Expected "personal" or "client-zero-storage".`,
    }) + '\n');
    process.exit(2);
  }
  if (values.profile === 'client-zero-storage') {
    process.stdout.write(JSON.stringify({
      ok: false,
      status: 'PROFILE_FORBIDDEN',
      code: 'PROFILE_FORBIDDEN',
      message: 'Tier 0 HTTP execution is forbidden under client-zero-storage profile',
    }) + '\n');
    process.exit(2);
  }
  const mod = await import(pathToFileURL(resolve(stepFile)).href);
  const stepDef = mod.default ?? mod;
  const inputs = JSON.parse(inputsJson);
  const result = await executeHttpStep(stepDef, inputs, {
    profile: values.profile,
    origin: values.origin,
  });
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exit(result.ok ? 0 : 1);
}
