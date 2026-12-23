#!/usr/bin/env node
// Summarise a Playwright trace's network log for the model: first-party calls only, secrets redacted.
// Usage: node trace-summary.mjs <traces-dir> [--all]   (--all keeps static files and third-party hosts)
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SECRET_HEADER = /cookie|authorization|token|csrf|xsrf|api[-_]?key|secret|session|signature|x-auth/i;
const SECRET_FIELD = /pass(word)?|token|secret|otp|pin$|cvv|cvc|card|iban|ssn|api[-_]?key|session|csrf|xsrf|signature|cookie|authorization|jwt|credential|private[-_]?key/i;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi;
const KEEP_HEADER = /^(content-type|accept|origin|referer|x-requested-with)$/i;
const STATIC = /^(image|font|text\/css|video|audio)|javascript/;
const STATIC_URL = /\.(woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico|css|m?js|map)(\?|$)/i;
const NOISE = /_private\/browser|\/rum\b|google-analytics|googletagmanager|doubleclick|segment\.|sentry|datadog|intercom|hotjar|mixpanel|amplitude|facebook\.net|clarity\.ms|\/(collect|track|beacon|log|rgstr|telemetry)\b/i;
const COOKIE_ATTR = /^(domain|path|expires|max-age|samesite|priority|httponly|secure)$/i;
const MAX_BODY = 2000;

export function summarizeTrace(dir, { keepAll = false } = {}) {
  if (!dir || !existsSync(dir)) {
    throw new Error(`no such folder: ${dir}`);
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.network'));
  if (!files.length) {
    throw new Error(`no .network file in ${dir}`);
  }

  const secretValues = new Set();

  const rememberSecret = (val) => {
    if (typeof val === 'string' && val.length >= 8) {
      secretValues.add(val);
    }
  };

  const redactValue = (key, value) => {
    if (SECRET_FIELD.test(key)) {
      rememberSecret(String(value ?? ''));
      return '[redacted]';
    }
    return value;
  };

  const redactJson = (node) => {
    if (Array.isArray(node)) return node.slice(0, 5).map(redactJson);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => {
          if (SECRET_FIELD.test(k)) {
            if (typeof v === 'string' || typeof v === 'number') rememberSecret(String(v));
            return [k, '[redacted]'];
          }
          return [k, redactJson(v)];
        })
      );
    }
    return node;
  };

  const resolveResourceText = (file, inlineText) => {
    if (file) {
      const direct = join(dir, file);
      if (existsSync(direct)) return readFileSync(direct, 'utf8');
      const inResources = join(dir, 'resources', file);
      if (existsSync(inResources)) return readFileSync(inResources, 'utf8');
    }
    return typeof inlineText === 'string' ? inlineText : undefined;
  };

  const readBody = (file, mime = '', inlineText) => {
    const text = resolveResourceText(file, inlineText);
    if (text === undefined) return undefined;
    if (/json/.test(mime) || /^\s*[\[{]/.test(text)) {
      try {
        return JSON.stringify(redactJson(JSON.parse(text))).slice(0, MAX_BODY);
      } catch {}
    }
    if (/x-www-form-urlencoded/.test(mime)) {
      return [...new URLSearchParams(text)]
        .map(([k, v]) => `${k}=${redactValue(k, v)}`)
        .join('&')
        .slice(0, MAX_BODY);
    }
    return /html/.test(mime) ? `[html, ${text.length} chars]` : text.slice(0, MAX_BODY);
  };

  const rememberHeaders = (list = []) => {
    for (const h of list) {
      if (!h?.name || !h?.value || !SECRET_HEADER.test(h.name)) continue;
      rememberSecret(h.value);
      for (const part of h.value.split(/[;,\s]+/)) {
        if (!part) continue;
        const eqIdx = part.indexOf('=');
        if (eqIdx > 0) {
          const k = part.slice(0, eqIdx);
          const v = part.slice(eqIdx + 1);
          if (!COOKIE_ATTR.test(k)) rememberSecret(v);
        } else if (!/^(Bearer|Basic)$/i.test(part)) {
          rememberSecret(part);
        }
      }
    }
  };

  const scrub = (text) => {
    let t = text.replace(BEARER, '$1 [redacted]');
    const sorted = [...secretValues].sort((a, b) => b.length - a.length);
    for (const v of sorted) {
      t = t.split(v).join('[redacted]');
    }
    return t;
  };

  const headers = (list = []) =>
    Object.fromEntries(
      list
        .filter((h) => KEEP_HEADER.test(h.name) || SECRET_HEADER.test(h.name))
        .map((h) => [h.name.toLowerCase(), SECRET_HEADER.test(h.name) ? '[redacted]' : h.value])
    );

  const stripQuery = (url) => {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (SECRET_FIELD.test(k)) {
        for (const val of u.searchParams.getAll(k)) rememberSecret(val);
        u.searchParams.set(k, '[redacted]');
      }
    }
    return u.toString();
  };

  const out = [];
  for (const f of files) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const s = JSON.parse(line).snapshot;
      if (!s?.request) continue;
      const { request: rq, response: rs = {} } = s;
      const mime = rs.content?.mimeType ?? '';
      rememberHeaders(rq.headers);
      rememberHeaders(rs.headers);
      if (!/^https?:/.test(rq.url)) continue;
      if (!keepAll && (STATIC.test(mime) || STATIC_URL.test(rq.url) || NOISE.test(rq.url))) continue;

      let requestBody;
      if (rq.postData) {
        requestBody = readBody(rq.postData._file, rq.postData.mimeType, rq.postData.text);
        if (requestBody === undefined && Array.isArray(rq.postData.params) && rq.postData.params.length) {
          requestBody = JSON.stringify(
            redactJson(Object.fromEntries(rq.postData.params.map((p) => [p.name, p.value])))
          );
        }
      }

      out.push({
        n: out.length,
        tab: s.pageref,
        at: s.startedDateTime,
        method: rq.method,
        url: stripQuery(rq.url),
        status: rs.status,
        requestHeaders: headers(rq.headers),
        requestBody,
        responseType: mime,
        responseBody: readBody(rs.content?._file, mime, rs.content?.text),
      });
    }
  }

  return JSON.parse(scrub(JSON.stringify(out)));
}

const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const dir = process.argv[2];
  const keepAll = process.argv.includes('--all');
  if (!dir) {
    console.error('usage: node trace-summary.mjs <traces-dir> [--all]');
    process.exit(2);
  }
  try {
    const out = summarizeTrace(dir, { keepAll });
    console.log(JSON.stringify(out, null, 1));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
