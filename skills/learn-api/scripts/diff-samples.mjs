#!/usr/bin/env node
// Compare two Playwright trace directories (or trace summaries) to detect changing URL/body parameter slots.
// Usage: node diff-samples.mjs <trace-dir-1> <trace-dir-2> [--all]
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { summarizeTrace } from './trace-summary.mjs';

function parseUrlSafe(raw) {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function pathSegments(pathname) {
  return pathname.split('/').filter(Boolean);
}

function inferPathSlotName(segments, idx) {
  const prev = idx > 0 ? segments[idx - 1] : '';
  if (prev && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(prev)) {
    const singular = prev.endsWith('s') && prev.length > 2 ? prev.slice(0, -1) : prev;
    return `${singular}Id`;
  }
  return `path_${idx}`;
}

function isRedacted(val) {
  return val === '[redacted]' || val === '%5Bredacted%5D';
}

function diffJsonNodes(a, b, prefix = '', out = []) {
  if (a === b) return out;
  if (isRedacted(a) || isRedacted(b)) return out;

  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      diffJsonNodes(a[i], b[i], `${prefix}[${i}]`, out);
    }
    return out;
  }

  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      const nextPath = prefix ? `${prefix}.${k}` : k;
      diffJsonNodes(a[k], b[k], nextPath, out);
    }
    return out;
  }

  const leafName = prefix.split('.').pop()?.replace(/\[\d+\]$/, '') || 'body';
  out.push({
    location: 'body',
    format: 'json',
    path: prefix || '$',
    name: leafName,
    sample1: a,
    sample2: b,
  });
  return out;
}

function parseBodyValue(body, contentType = '') {
  if (body === undefined || body === null) return { kind: 'none', value: undefined };
  if (typeof body === 'object') return { kind: 'json', value: body };
  const text = String(body);
  if (/json/i.test(contentType) || /^\s*[\[{]/.test(text)) {
    try {
      return { kind: 'json', value: JSON.parse(text) };
    } catch {}
  }
  if (/x-www-form-urlencoded/i.test(contentType) || /^[^=\s]+=[^&]*(&[^=\s]+=[^&]*)*$/.test(text)) {
    return { kind: 'form', value: new URLSearchParams(text) };
  }
  return { kind: 'text', value: text };
}

function diffBodies(r1, r2) {
  const ct1 = r1.requestHeaders?.['content-type'] || '';
  const ct2 = r2.requestHeaders?.['content-type'] || '';
  const b1 = parseBodyValue(r1.requestBody, ct1);
  const b2 = parseBodyValue(r2.requestBody, ct2);

  if (b1.kind === 'none' && b2.kind === 'none') return [];
  if (b1.kind === 'json' && b2.kind === 'json') {
    return diffJsonNodes(b1.value, b2.value);
  }
  if (b1.kind === 'form' && b2.kind === 'form') {
    const keys = [...new Set([...b1.value.keys(), ...b2.value.keys()])].sort();
    const slots = [];
    for (const k of keys) {
      const v1 = b1.value.get(k);
      const v2 = b2.value.get(k);
      if (v1 !== v2 && !isRedacted(v1) && !isRedacted(v2)) {
        slots.push({
          location: 'body',
          format: 'form',
          path: k,
          name: k,
          sample1: v1,
          sample2: v2,
        });
      }
    }
    return slots;
  }
  if (r1.requestBody !== r2.requestBody && !isRedacted(r1.requestBody) && !isRedacted(r2.requestBody)) {
    return [{
      location: 'body',
      format: 'text',
      path: '$',
      name: 'body',
      sample1: r1.requestBody,
      sample2: r2.requestBody,
    }];
  }
  return [];
}

function diffPair(r1, r2) {
  const u1 = parseUrlSafe(r1.url);
  const u2 = parseUrlSafe(r2.url);
  if (!u1 || !u2) return null;

  const slots = [];
  const segs1 = pathSegments(u1.pathname);
  const segs2 = pathSegments(u2.pathname);
  const templateSegs = [...segs1];

  if (segs1.length === segs2.length) {
    for (let i = 0; i < segs1.length; i++) {
      if (segs1[i] !== segs2[i] && !isRedacted(segs1[i]) && !isRedacted(segs2[i])) {
        const name = inferPathSlotName(segs1, i);
        slots.push({
          location: 'path',
          index: i,
          name,
          sample1: segs1[i],
          sample2: segs2[i],
        });
        templateSegs[i] = `{${name}}`;
      }
    }
  }

  const queryKeys = [...new Set([...u1.searchParams.keys(), ...u2.searchParams.keys()])].sort();
  const templateQuery = [];
  for (const k of queryKeys) {
    const v1 = u1.searchParams.get(k);
    const v2 = u2.searchParams.get(k);
    if (v1 !== v2 && !isRedacted(v1) && !isRedacted(v2)) {
      slots.push({
        location: 'query',
        name: k,
        path: k,
        sample1: v1,
        sample2: v2,
      });
      templateQuery.push(`${k}={${k}}`);
    } else if (v1 !== null) {
      templateQuery.push(`${k}=${isRedacted(v1) ? '[redacted]' : v1}`);
    }
  }

  const bodySlots = diffBodies(r1, r2);
  slots.push(...bodySlots);

  const basePath = templateSegs.length ? `/${templateSegs.join('/')}` : '/';
  const urlTemplate = `${u1.origin}${basePath}${templateQuery.length ? `?${templateQuery.join('&')}` : ''}`;

  return {
    method: r1.method,
    urlTemplate,
    sample1Url: r1.url,
    sample2Url: r2.url,
    status: [r1.status, r2.status],
    responseChanged: r1.responseBody !== r2.responseBody,
    slots,
  };
}

export function diffSamples(summary1 = [], summary2 = []) {
  const used2 = new Set();
  const pairs = [];
  const unmatched1 = [];

  // Pass 1: exact (method, origin, pathname)
  for (const r1 of summary1) {
    const u1 = parseUrlSafe(r1.url);
    if (!u1) {
      unmatched1.push(r1);
      continue;
    }
    const idx2 = summary2.findIndex((r2, i) => {
      if (used2.has(i) || r2.method !== r1.method) return false;
      const u2 = parseUrlSafe(r2.url);
      return u2 && u2.origin === u1.origin && u2.pathname === u1.pathname;
    });
    if (idx2 !== -1) {
      used2.add(idx2);
      pairs.push([r1, summary2[idx2]]);
    } else {
      unmatched1.push(r1);
    }
  }

  // Pass 2: structural path match (same method, origin, segment count, >= 1 matching static segment)
  const stillUnmatched1 = [];
  for (const r1 of unmatched1) {
    const u1 = parseUrlSafe(r1.url);
    if (!u1) {
      stillUnmatched1.push(r1);
      continue;
    }
    const segs1 = pathSegments(u1.pathname);
    let bestIdx = -1;
    let bestScore = 0;

    for (let i = 0; i < summary2.length; i++) {
      if (used2.has(i)) continue;
      const r2 = summary2[i];
      if (r2.method !== r1.method) continue;
      const u2 = parseUrlSafe(r2.url);
      if (!u2 || u2.origin !== u1.origin) continue;
      const segs2 = pathSegments(u2.pathname);
      if (segs1.length !== segs2.length || segs1.length === 0) continue;

      let matches = 0;
      for (let s = 0; s < segs1.length; s++) {
        if (segs1[s] === segs2[s]) matches++;
      }
      if (matches >= 1 && matches > bestScore) {
        bestScore = matches;
        bestIdx = i;
      }
    }

    if (bestIdx !== -1) {
      used2.add(bestIdx);
      pairs.push([r1, summary2[bestIdx]]);
    } else {
      stillUnmatched1.push(r1);
    }
  }

  const unmatched2 = summary2.filter((_, i) => !used2.has(i));
  const candidates = [];
  let unchangedCount = 0;

  for (const [r1, r2] of pairs) {
    const diff = diffPair(r1, r2);
    if (!diff) continue;
    if (diff.slots.length === 0) {
      unchangedCount++;
    } else {
      candidates.push(diff);
    }
  }

  candidates.sort((a, b) => {
    const scoreA = (a.responseChanged ? 100 : 0) + (a.method !== 'GET' ? 10 : 0) + a.slots.length;
    const scoreB = (b.responseChanged ? 100 : 0) + (b.method !== 'GET' ? 10 : 0) + b.slots.length;
    return scoreB - scoreA;
  });

  const seenParams = new Set();
  const parameters = [];
  for (const c of candidates) {
    for (const slot of c.slots) {
      const key = `${slot.location}:${slot.path || slot.name}`;
      if (!seenParams.has(key)) {
        seenParams.add(key);
        parameters.push({
          name: slot.name,
          location: slot.location,
          path: slot.path || String(slot.index),
          sample1: slot.sample1,
          sample2: slot.sample2,
        });
      }
    }
  }

  return {
    sample1Count: summary1.length,
    sample2Count: summary2.length,
    candidates,
    parameters,
    unchangedCount,
    unmatchedSample1: stillUnmatched1.map((r) => ({ method: r.method, url: r.url })),
    unmatchedSample2: unmatched2.map((r) => ({ method: r.method, url: r.url })),
  };
}

function loadInput(pathOrDir, opts) {
  const st = statSync(pathOrDir);
  if (st.isDirectory()) {
    return summarizeTrace(pathOrDir, opts);
  }
  return JSON.parse(readFileSync(pathOrDir, 'utf8'));
}

export function diffTraceDirs(dir1, dir2, opts = {}) {
  const s1 = loadInput(dir1, opts);
  const s2 = loadInput(dir2, opts);
  return diffSamples(s1, s2);
}

const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const keepAll = process.argv.includes('--all');
  const [dir1, dir2] = args;
  if (!dir1 || !dir2) {
    console.error('usage: node diff-samples.mjs <trace-dir-1> <trace-dir-2> [--all]');
    process.exit(2);
  }
  try {
    const result = diffTraceDirs(dir1, dir2, { keepAll });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
