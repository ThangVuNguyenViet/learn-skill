import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getVaultPath,
  readVault,
  writeVault,
} from '../skills/learn/scripts/session-vault.mjs';

test('Seam 1.1: domain session vault writes 0700 dir and 0600 file and refuses client-zero-storage', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-'));
  try {
    const origin = 'https://seller.example.com';
    const record = {
      origin,
      storageState: {
        cookies: [
          { name: 'sid', value: 'secret-session-123', domain: 'seller.example.com', path: '/', httpOnly: true, secure: true },
        ],
        origins: [
          { origin, localStorage: [{ name: 'csrf_token', value: 'csrf-abc' }] },
        ],
      },
      lastVerifiedAt: '2026-11-22T18:00:00.000Z',
    };

    const { path: vaultPath } = writeVault(origin, record, { homeDir: tmpHome, profile: 'personal' });
    assert.equal(vaultPath, getVaultPath(origin, { homeDir: tmpHome }));
    assert.ok(vaultPath.startsWith(join(tmpHome, '.learn-skill', 'sessions')));

    const dirMode = statSync(join(tmpHome, '.learn-skill', 'sessions')).mode & 0o777;
    const fileMode = statSync(vaultPath).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);

    const loaded = readVault(origin, { homeDir: tmpHome, profile: 'personal' });
    assert.equal(loaded.storageState.cookies[0].value, 'secret-session-123');

    assert.throws(
      () => readVault(origin, { homeDir: tmpHome, profile: 'client-zero-storage' }),
      (err) => err.code === 'PROFILE_FORBIDDEN'
    );
    assert.throws(
      () => writeVault('https://other.example.com', record, { homeDir: tmpHome, profile: 'client-zero-storage' }),
      (err) => err.code === 'PROFILE_FORBIDDEN'
    );
    assert.equal(existsSync(getVaultPath('https://other.example.com', { homeDir: tmpHome })), false);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { runStep } from '../skills/learn/scripts/run-step.mjs';

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        origin: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
      });
    });
  });
}

test('Seam 1.2: Tier 0 bare HTTP executes with vault cookies without invoking browser adapter', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-2-'));
  let receivedCookie = null;
  let browserCalled = false;

  const srv = await startMockServer((req, res) => {
    if (req.url.startsWith('/api/orders')) {
      receivedCookie = req.headers.cookie || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ orders: [{ id: 'ord-1', total: 42 }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: {
        cookies: [
          { name: 'session_id', value: 'vault-cookie-xyz', domain: '127.0.0.1', path: '/' },
        ],
        origins: [],
      },
    }, { homeDir: tmpHome });

    const stepPath = join(tmpHome, 'step-orders.mjs');
    writeFileSync(stepPath, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  request(inputs) {
    return {
      method: 'GET',
      url: ${JSON.stringify(srv.origin)} + '/api/orders?shop=' + encodeURIComponent(inputs.shop),
      headers: { accept: 'application/json' },
    };
  },
  check(data) {
    if (!Array.isArray(data.orders) || data.orders.length === 0) throw new Error('no orders');
  },
};
`);

    const result = await runStep({
      workflow: 'do-orders',
      stepFile: stepPath,
      inputs: { shop: 'alpha' },
      homeDir: tmpHome,
      browserAdapter: async () => {
        browserCalled = true;
        return { ok: true, data: {} };
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.tier, 0);
    assert.equal(browserCalled, false);
    assert.match(receivedCookie, /session_id=vault-cookie-xyz/);
    assert.deepEqual(result.data, { orders: [{ id: 'ord-1', total: 42 }] });

    const savedOut = JSON.parse(readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-orders', 'out', 'step-orders.json'), 'utf8'));
    assert.deepEqual(savedOut, { orders: [{ id: 'ord-1', total: 42 }] });

    const logLines = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-orders', 'steps.log'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(logLines.length, 1);
    assert.equal(logLines[0].tier, 0);
    assert.equal(logLines[0].fallback, false);
    assert.equal(logLines[0].ok, true);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.3: dynamic CSRF and Authorization extraction from cookie, localStorage, and HTML meta pre-fetch', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-3-'));
  const seen = [];

  const srv = await startMockServer((req, res) => {
    if (req.url === '/dashboard' && req.method === 'GET') {
      if (!String(req.headers.cookie || '').includes('sid=sess-1')) {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'prefetched=yes; Path=/; HttpOnly',
      });
      res.end('<html><head><meta name="csrf-token" content="meta-csrf-999"></head><body>ok</body></html>');
      return;
    }
    if (req.url === '/api/submit' && req.method === 'POST') {
      seen.push({
        auth: req.headers.authorization,
        csrf: req.headers['x-csrf-token'],
        xsrf: req.headers['x-xsrf-token'],
        cookie: req.headers.cookie,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ saved: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: {
        cookies: [
          { name: 'sid', value: 'sess-1', domain: '127.0.0.1', path: '/' },
          { name: 'csrftoken', value: 'cookie-csrf-111', domain: '127.0.0.1', path: '/' },
        ],
        origins: [
          {
            origin: srv.origin,
            localStorage: [
              { name: 'access_token', value: 'jwt-token-abc' },
              { name: 'ls_csrf', value: 'storage-csrf-222' },
            ],
          },
        ],
      },
    }, { homeDir: tmpHome });

    // Case A: cookie CSRF + localStorage Authorization
    const stepCookie = join(tmpHome, 'step-cookie-csrf.mjs');
    writeFileSync(stepCookie, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  auth: { header: 'Authorization', prefix: 'Bearer ', source: { type: 'localStorage', key: 'access_token' } },
  csrf: { header: 'x-csrf-token', source: { type: 'cookie', name: 'csrftoken' } },
  request: () => ({ method: 'POST', url: ${JSON.stringify(srv.origin)} + '/api/submit', body: { a: 1 } }),
};
`);
    const resA = await runStep({ workflow: 'do-csrf', stepFile: stepCookie, homeDir: tmpHome });
    assert.equal(resA.ok, true);
    assert.equal(seen[0].auth, 'Bearer jwt-token-abc');
    assert.equal(seen[0].csrf, 'cookie-csrf-111');

    // Case B: localStorage CSRF
    const stepStorage = join(tmpHome, 'step-storage-csrf.mjs');
    writeFileSync(stepStorage, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  csrf: { header: 'x-xsrf-token', source: { type: 'localStorage', key: 'ls_csrf' } },
  request: () => ({ method: 'POST', url: ${JSON.stringify(srv.origin)} + '/api/submit', body: { b: 2 } }),
};
`);
    const resB = await runStep({ workflow: 'do-csrf', stepFile: stepStorage, homeDir: tmpHome });
    assert.equal(resB.ok, true);
    assert.equal(seen[1].xsrf, 'storage-csrf-222');

    // Case C: HTML meta pre-fetch CSRF
    const stepMeta = join(tmpHome, 'step-meta-csrf.mjs');
    writeFileSync(stepMeta, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  csrf: { header: 'x-csrf-token', source: { type: 'meta', url: ${JSON.stringify(srv.origin)} + '/dashboard', metaName: 'csrf-token' } },
  request: () => ({ method: 'POST', url: ${JSON.stringify(srv.origin)} + '/api/submit', body: { c: 3 } }),
};
`);
    const resC = await runStep({ workflow: 'do-csrf', stepFile: stepMeta, homeDir: tmpHome });
    assert.equal(resC.ok, true);
    assert.equal(seen[2].csrf, 'meta-csrf-999');
    assert.match(seen[2].cookie, /prefetched=yes/);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

test('Seam 1.4: 401 triggers refresh recipe + vault update + retry, and exits AUTH_REQUIRED when refresh absent or fails', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-4-'));
  let refreshCalls = 0;
  let failRefresh = false;

  const srv = await startMockServer((req, res) => {
    if (req.url === '/api/auth/refresh' && req.method === 'POST') {
      refreshCalls++;
      if (failRefresh) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'refresh_expired' }));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'sid=fresh-cookie-2; Path=/; HttpOnly',
      });
      res.end(JSON.stringify({ accessToken: 'fresh-jwt-2' }));
      return;
    }
    if (req.url === '/api/profile') {
      const cookie = String(req.headers.cookie || '');
      const auth = String(req.headers.authorization || '');
      if (cookie.includes('sid=fresh-cookie-2') && auth === 'Bearer fresh-jwt-2') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ user: 'alice' }));
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'expired' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const stepPath = join(tmpHome, 'step-profile.mjs');
    writeFileSync(stepPath, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  auth: { header: 'Authorization', prefix: 'Bearer ', source: { type: 'localStorage', key: 'access_token' } },
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/profile' }),
};
`);

    // Case A: 401 -> refresh recipe succeeds -> vault updated -> retry succeeds
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: {
        cookies: [{ name: 'sid', value: 'stale-cookie-1', domain: '127.0.0.1', path: '/' }],
        origins: [{ origin: srv.origin, localStorage: [{ name: 'access_token', value: 'stale-jwt-1' }] }],
      },
      refreshRecipe: {
        url: srv.origin + '/api/auth/refresh',
        method: 'POST',
        tokenTarget: { type: 'localStorage', key: 'access_token', jsonPath: 'accessToken' },
      },
    }, { homeDir: tmpHome });

    const resA = await runStep({ workflow: 'do-profile', stepFile: stepPath, homeDir: tmpHome });
    assert.equal(resA.ok, true);
    assert.equal(resA.refreshed, true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(resA.data, { user: 'alice' });

    const updatedVault = readVault(srv.origin, { homeDir: tmpHome });
    assert.equal(updatedVault.storageState.cookies.find((c) => c.name === 'sid').value, 'fresh-cookie-2');
    assert.equal(updatedVault.storageState.origins[0].localStorage.find((x) => x.name === 'access_token').value, 'fresh-jwt-2');

    // Case B: 401 and refresh fails -> structured AUTH_REQUIRED exit via CLI
    failRefresh = true;
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: {
        cookies: [{ name: 'sid', value: 'stale-cookie-1', domain: '127.0.0.1', path: '/' }],
        origins: [{ origin: srv.origin, localStorage: [{ name: 'access_token', value: 'stale-jwt-1' }] }],
      },
      refreshRecipe: {
        url: srv.origin + '/api/auth/refresh',
        method: 'POST',
      },
    }, { homeDir: tmpHome });

    let cliExitCode = 0;
    let cliStdout = '';
    try {
      await execFileAsync('node', ['skills/learn/scripts/run-step.mjs', 'do-profile', stepPath, '{}'], {
        env: { ...process.env, HOME: tmpHome },
        encoding: 'utf8',
      });
    } catch (err) {
      cliExitCode = err.code;
      cliStdout = err.stdout;
    }
    assert.notEqual(cliExitCode, 0);
    const parsedFail = JSON.parse(cliStdout.trim());
    assert.equal(parsedFail.ok, false);
    assert.equal(parsedFail.status, 'AUTH_REQUIRED');
    assert.equal(parsedFail.reason, 'refresh_failed');

    // Case C: 401 and refresh recipe absent -> structured AUTH_REQUIRED
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: {
        cookies: [{ name: 'sid', value: 'stale-cookie-1', domain: '127.0.0.1', path: '/' }],
        origins: [],
      },
    }, { homeDir: tmpHome });
    const resC = await runStep({ workflow: 'do-profile', stepFile: stepPath, homeDir: tmpHome });
    assert.equal(resC.ok, false);
    assert.equal(resC.status, 'AUTH_REQUIRED');
    assert.equal(resC.reason, 'no_refresh_recipe');
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.5: 403 bot-block automatically falls back to Rung 1 browser adapter and logs fallback', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-5-'));
  const adapterCalls = [];

  const srv = await startMockServer((req, res) => {
    res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
    res.end('<html><body>Just a moment...</body></html>');
  });

  try {
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: { cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/' }], origins: [] },
    }, { homeDir: tmpHome });

    const stepPath = join(tmpHome, 'step-catalog.mjs');
    const rung1Path = join(tmpHome, 'step-catalog.browser.mjs');
    const rung4Path = join(tmpHome, 'step-catalog.click.mjs');

    writeFileSync(stepPath, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  fallback: './step-catalog.browser.mjs',
  clickFallback: './step-catalog.click.mjs',
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/catalog' }),
};
`);
    writeFileSync(rung1Path, `export default async (page, inputs) => ({ items: ['from-rung-1'], q: inputs.q });
`);
    writeFileSync(rung4Path, `export default async (page, inputs) => ({ items: ['from-rung-4'], q: inputs.q });
`);

    // Case A: 403 -> Rung 1 succeeds
    const resA = await runStep({
      workflow: 'do-catalog',
      stepFile: stepPath,
      inputs: { q: 'shoes' },
      homeDir: tmpHome,
      browserAdapter: async ({ stepFile, tier, inputs }) => {
        adapterCalls.push({ stepFile, tier, inputs });
        return { ok: true, data: { items: ['from-rung-1'], q: inputs.q } };
      },
    });

    assert.equal(resA.ok, true);
    assert.equal(resA.tier, 1);
    assert.equal(resA.fallback, true);
    assert.equal(resA.fallbackFrom, 0);
    assert.deepEqual(resA.data, { items: ['from-rung-1'], q: 'shoes' });
    assert.equal(adapterCalls.length, 1);
    assert.equal(adapterCalls[0].stepFile, rung1Path);

    const logLines = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-catalog', 'steps.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(logLines[0].fallback, true);
    assert.equal(logLines[0].tier, 1);
    assert.equal(logLines[0].fallbackFrom, 0);

    // Case B: 403 -> Rung 1 fails -> Rung 4 click fallback succeeds
    const resB = await runStep({
      workflow: 'do-catalog',
      stepFile: stepPath,
      inputs: { q: 'bags' },
      homeDir: tmpHome,
      browserAdapter: async ({ stepFile, tier, inputs }) => {
        adapterCalls.push({ stepFile, tier, inputs });
        if (stepFile === rung1Path) return { ok: false, error: 'in-page fetch blocked' };
        return { ok: true, data: { items: ['from-rung-4'], q: inputs.q } };
      },
    });

    assert.equal(resB.ok, true);
    assert.equal(resB.tier, 4);
    assert.equal(resB.fallback, true);
    assert.deepEqual(resB.data, { items: ['from-rung-4'], q: 'bags' });
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.6: --profile=client-zero-storage strictly refuses Tier 0 and vault access while allowing Rung 1 browser steps', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-6-'));
  let serverHit = false;

  const srv = await startMockServer((req, res) => {
    serverHit = true;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  try {
    const tier0NamedPath = join(tmpHome, 'step-named-tier0.mjs');
    writeFileSync(tier0NamedPath, `export const tier = 0;
export function request() { return { method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/secret' }; }
`);

    const vaultImportPath = join(tmpHome, 'step-vault-import.mjs');
    writeFileSync(vaultImportPath, `import { readVault } from ${JSON.stringify(join(process.cwd(), 'skills/learn/scripts/session-vault.mjs'))};
export default async function run() { return readVault(${JSON.stringify(srv.origin)}); }
`);

    // 1. run-step.mjs CLI refuses named-export Tier 0 step under client-zero-storage
    let exit1 = 0;
    let out1 = '';
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/run-step.mjs',
        'do-carehub',
        tier0NamedPath,
        '{}',
        '--profile=client-zero-storage',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      exit1 = err.code;
      out1 = err.stdout;
    }
    assert.notEqual(exit1, 0);
    assert.equal(JSON.parse(out1.trim()).status, 'PROFILE_FORBIDDEN');
    assert.equal(serverHit, false);

    // 2. run-step.mjs CLI refuses vault-importing step before importing it
    let exit2 = 0;
    let out2 = '';
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/run-step.mjs',
        'do-carehub',
        vaultImportPath,
        '{}',
        '--profile=client-zero-storage',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      exit2 = err.code;
      out2 = err.stdout;
    }
    assert.notEqual(exit2, 0);
    assert.equal(JSON.parse(out2.trim()).status, 'PROFILE_FORBIDDEN');

    // 3. http-step.mjs CLI refuses client-zero-storage
    let exit3 = 0;
    let out3 = '';
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/http-step.mjs',
        tier0NamedPath,
        '{}',
        '--profile=client-zero-storage',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      exit3 = err.code;
      out3 = err.stdout;
    }
    assert.notEqual(exit3, 0);
    assert.equal(JSON.parse(out3.trim()).status, 'PROFILE_FORBIDDEN');
    assert.equal(serverHit, false);

    // 4. Valid Rung 1 browser step succeeds under client-zero-storage without creating sessions/
    const rung1Path = join(tmpHome, 'step-rung1.mjs');
    writeFileSync(rung1Path, `export async function run(ctx) { return { appId: 'app-123' }; }
`);
    const adapterPath = join(tmpHome, 'mock-adapter.mjs');
    writeFileSync(adapterPath, `export default async function({ inputs }) { return { ok: true, data: { appId: 'app-123', shop: inputs.shop } }; }
`);

    const { stdout: okOut } = await execFileAsync('node', [
      'skills/learn/scripts/run-step.mjs',
      'do-carehub',
      rung1Path,
      JSON.stringify({ shop: 'my-shop' }),
      '--profile=client-zero-storage',
      '--browser-adapter=' + adapterPath,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    assert.match(okOut, /app-123/);
    assert.equal(existsSync(join(tmpHome, '.learn-skill', 'sessions')), false);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import vm from 'node:vm';

test('Seam 1.7: defaultPlaywrightAdapter executes ES module steps without SyntaxError and catches Playwright errors for fallback', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-7-'));
  const srv = await startMockServer((req, res) => {
    res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
    res.end('<html><body>Blocked</body></html>');
  });

  try {
    // Case A: export default async (page, inputs) => ...
    const esmDefaultPath = join(tmpHome, 'step-esm-default.mjs');
    writeFileSync(esmDefaultPath, `export const tier = 1;
export default async (page, inputs) => ({
  items: ['esm-default'],
  q: inputs.q,
  title: await page.title(),
});
`);

    const capturedCodes = [];
    const evalPromises = [];
    const verifyingExec = (cmd, args) => {
      assert.equal(cmd, 'npx');
      const runCodeIdx = args.indexOf('run-code');
      const code = args[runCodeIdx + 1];
      capturedCodes.push(code);
      const fn = vm.runInNewContext('(' + code + ')', { URL, URLSearchParams, JSON });
      const mockPage = {
        title: async () => 'Mock Shop',
        evaluate: async (evalFn, arg) => {
          const browserCtx = {
            document: { location: { host: 'seller.example.com' } },
            window: { location: { href: 'https://seller.example.com/app' } },
            URL,
            URLSearchParams,
            JSON,
          };
          const wrapped = vm.runInNewContext('(' + evalFn.toString() + ')', browserCtx);
          return await wrapped(arg);
        },
      };
      evalPromises.push(fn(mockPage).then((r) => JSON.parse(JSON.stringify(r))));
      return JSON.stringify({ ok: true });
    };

    const resA = await runStep({
      workflow: 'do-esm',
      stepFile: esmDefaultPath,
      inputs: { q: 'shoes' },
      homeDir: tmpHome,
      execFileSync: verifyingExec,
    });
    assert.equal(resA.ok, true);
    const evalA = await evalPromises.shift();
    assert.deepEqual(evalA, { items: ['esm-default'], q: 'shoes', title: 'Mock Shop' });

    // Case A2: legacy raw function (no export) still works
    const legacyPath = join(tmpHome, 'step-legacy.js');
    writeFileSync(legacyPath, `async (page, inputs) => ({ legacy: true, q: inputs.q, title: await page.title() });\n`);
    const resLegacy = await runStep({
      workflow: 'do-legacy',
      stepFile: legacyPath,
      inputs: { q: 'boots' },
      homeDir: tmpHome,
      execFileSync: verifyingExec,
    });
    assert.equal(resLegacy.ok, true);
    const evalLegacy = await evalPromises.shift();
    assert.deepEqual(evalLegacy, { legacy: true, q: 'boots', title: 'Mock Shop' });

    // Case B: export async function run(ctx) under client-zero-storage
    const esmRunCtxPath = join(tmpHome, 'step-esm-ctx.mjs');
    writeFileSync(esmRunCtxPath, `const prefix = 'host:';
export async function run(ctx) {
  return { ready: true, shop: ctx.shop, host: prefix + document.location.host };
}
`);
    const resB = await runStep({
      workflow: 'do-carehub',
      stepFile: esmRunCtxPath,
      inputs: { shop: 'alpha' },
      profile: 'client-zero-storage',
      homeDir: tmpHome,
      execFileSync: verifyingExec,
    });
    assert.equal(resB.ok, true);
    const evalB = await evalPromises.shift();
    assert.deepEqual(evalB, { ready: true, shop: 'alpha', host: 'host:seller.example.com' });

    // Case C: Tier 0 403 -> Rung 1 execFileSync throws -> caught cleanly -> Rung 4 click fallback succeeds + steps.log written
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: { cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/' }], origins: [] },
    }, { homeDir: tmpHome });

    const tier0Path = join(tmpHome, 'step-fb.mjs');
    const rung1Path = join(tmpHome, 'step-fb.browser.mjs');
    const rung4Path = join(tmpHome, 'step-fb.click.mjs');
    writeFileSync(tier0Path, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  fallback: './step-fb.browser.mjs',
  clickFallback: './step-fb.click.mjs',
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/items' }),
};
`);
    writeFileSync(rung1Path, `export default async (page, inputs) => ({ from: 'rung1', q: inputs.q });\n`);
    writeFileSync(rung4Path, `export default async (page, inputs) => ({ from: 'rung4', q: inputs.q });\n`);

    let callCount = 0;
    const fallbackExec = (cmd, args) => {
      callCount++;
      const code = args[args.indexOf('run-code') + 1];
      // Ensure generated code parses cleanly in vm without SyntaxError
      vm.runInNewContext('(' + code + ')', { URL, URLSearchParams, JSON });
      if (callCount === 1) {
        const err = new Error('Command failed: playwright error');
        err.stdout = '### Error: in-page fetch blocked';
        throw err;
      }
      return JSON.stringify({ from: 'rung4', q: 'hats' });
    };

    const resC = await runStep({
      workflow: 'do-fb-default',
      stepFile: tier0Path,
      inputs: { q: 'hats' },
      homeDir: tmpHome,
      execFileSync: fallbackExec,
    });
    assert.equal(callCount, 2);
    assert.equal(resC.ok, true);
    assert.equal(resC.tier, 4);
    assert.equal(resC.fallback, true);
    assert.deepEqual(resC.data, { from: 'rung4', q: 'hats' });

    const logLines = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-fb-default', 'steps.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(logLines.length, 1);
    assert.equal(logLines[0].ok, true);
    assert.equal(logLines[0].tier, 4);
    assert.equal(logLines[0].fallback, true);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.8: cross-origin 3xx redirects strip Cookie, Authorization, CSRF, and dynamicHeaders while preserving same-origin redirects', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-8-'));
  const srv2Headers = [];
  const srv1SameOriginHeaders = [];

  const srv2 = await startMockServer((req, res) => {
    srv2Headers.push({ ...req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ landed: true }));
  });

  const srv1 = await startMockServer((req, res) => {
    if (req.url === '/same-origin-start') {
      res.writeHead(302, { location: '/same-origin-end' });
      res.end();
      return;
    }
    if (req.url === '/same-origin-end') {
      srv1SameOriginHeaders.push({ ...req.headers });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sameOrigin: true }));
      return;
    }
    if (req.url === '/cross-origin-start') {
      res.writeHead(302, { location: `${srv2.origin}/landing` });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    writeVault(srv1.origin, {
      origin: srv1.origin,
      storageState: {
        cookies: [
          { name: 'secret_sid', value: 'top-secret', domain: '127.0.0.1', path: '/' },
          { name: 'csrftoken', value: 'csrf-secret', domain: '127.0.0.1', path: '/' },
        ],
        origins: [
          {
            origin: srv1.origin,
            localStorage: [
              { name: 'access_token', value: 'bearer-secret' },
              { name: 'custom_tok', value: 'custom-secret' },
            ],
          },
        ],
      },
    }, { homeDir: tmpHome });

    const sameStep = join(tmpHome, 'step-same.mjs');
    writeFileSync(sameStep, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv1.origin)},
  auth: { header: 'Authorization', prefix: 'Bearer ', source: { type: 'localStorage', key: 'access_token' } },
  csrf: { header: 'x-csrf-token', source: { type: 'cookie', name: 'csrftoken' } },
  dynamicHeaders: [{ header: 'x-custom-auth', source: { type: 'localStorage', key: 'custom_tok' } }],
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv1.origin)} + '/same-origin-start' }),
};
`);
    const sameRes = await runStep({ workflow: 'do-redir', stepFile: sameStep, homeDir: tmpHome });
    assert.equal(sameRes.ok, true);
    assert.equal(srv1SameOriginHeaders.length, 1);
    assert.match(srv1SameOriginHeaders[0].cookie, /secret_sid=top-secret/);
    assert.equal(srv1SameOriginHeaders[0].authorization, 'Bearer bearer-secret');
    assert.equal(srv1SameOriginHeaders[0]['x-csrf-token'], 'csrf-secret');
    assert.equal(srv1SameOriginHeaders[0]['x-custom-auth'], 'custom-secret');

    const crossStep = join(tmpHome, 'step-cross.mjs');
    writeFileSync(crossStep, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv1.origin)},
  auth: { header: 'Authorization', prefix: 'Bearer ', source: { type: 'localStorage', key: 'access_token' } },
  csrf: { header: 'x-csrf-token', source: { type: 'cookie', name: 'csrftoken' } },
  dynamicHeaders: [{ header: 'x-custom-auth', source: { type: 'localStorage', key: 'custom_tok' } }],
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv1.origin)} + '/cross-origin-start' }),
};
`);
    const crossRes = await runStep({ workflow: 'do-redir', stepFile: crossStep, homeDir: tmpHome });
    assert.equal(crossRes.ok, true);
    assert.equal(srv2Headers.length, 1);
    assert.equal(srv2Headers[0].cookie, undefined);
    assert.equal(srv2Headers[0].authorization, undefined);
    assert.equal(srv2Headers[0]['x-csrf-token'], undefined);
    assert.equal(srv2Headers[0]['x-custom-auth'], undefined);
  } finally {
    await srv1.close();
    await srv2.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { chmodSync, mkdirSync } from 'node:fs';

test('Seam 1.9: browser.mjs save-session enforces 0700/0600 permissions, filters cookies/origins to target domain, and preserves refreshRecipe', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-9-'));
  const fakeBin = join(tmpHome, 'bin');
  mkdirSync(fakeBin, { recursive: true });
  const probePath = join(tmpHome, 'probe.json');

  const multiDomainState = {
    cookies: [
      { name: 'host_sid', value: 'keep-host', domain: 'app.example.com', path: '/' },
      { name: 'parent_sid', value: 'keep-parent', domain: '.example.com', path: '/' },
      { name: 'sub_sid', value: 'drop-sub', domain: 'sub.app.example.com', path: '/' },
      { name: 'other_sid', value: 'drop-other', domain: 'other.example.com', path: '/' },
      { name: 'evil_sid', value: 'drop-evil', domain: '.evil.com', path: '/' },
    ],
    origins: [
      { origin: 'https://app.example.com', localStorage: [{ name: 'app_tok', value: 'keep-ls' }] },
      { origin: 'https://other.example.com', localStorage: [{ name: 'other_tok', value: 'drop-ls' }] },
      { origin: 'https://evil.com', localStorage: [{ name: 'evil_tok', value: 'drop-evil-ls' }] },
    ],
  };

  const fakeNpx = join(fakeBin, 'npx');
  writeFileSync(fakeNpx, `#!/usr/bin/env node
import { statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
const idx = args.indexOf('state-save');
if (idx !== -1) {
  const outPath = args[idx + 1];
  const dirMode = statSync(dirname(outPath)).mode & 0o777;
  let preFileMode = null;
  try { preFileMode = statSync(outPath).mode & 0o777; } catch {}
  writeFileSync(outPath, ${JSON.stringify(JSON.stringify(multiDomainState))});
  const postFileMode = statSync(outPath).mode & 0o777;
  writeFileSync(${JSON.stringify(probePath)}, JSON.stringify({ dirMode, preFileMode, postFileMode }));
}
`);
  chmodSync(fakeNpx, 0o755);

  try {
    const targetOrigin = 'https://app.example.com';
    const existingRecipe = {
      url: 'https://app.example.com/api/auth/refresh',
      method: 'POST',
      tokenTarget: { type: 'localStorage', key: 'app_tok', jsonPath: 'token' },
    };
    writeVault(targetOrigin, {
      origin: targetOrigin,
      storageState: { cookies: [{ name: 'old', value: '1', domain: 'app.example.com', path: '/' }], origins: [] },
      refreshRecipe: existingRecipe,
    }, { homeDir: tmpHome });

    const { stdout } = await execFileAsync('node', [
      'skills/learn/scripts/browser.mjs',
      'do-app',
      'save-session',
      targetOrigin,
    ], {
      env: { ...process.env, HOME: tmpHome, PATH: `${fakeBin}:${process.env.PATH}` },
      encoding: 'utf8',
    });

    const res = JSON.parse(stdout.trim());
    assert.equal(res.ok, true);
    assert.equal(res.origin, targetOrigin);

    const probe = JSON.parse(readFileSync(probePath, 'utf8'));
    assert.equal(probe.dirMode, 0o700);
    assert.equal(probe.preFileMode, 0o600);
    assert.equal(probe.postFileMode, 0o600);

    const runDir = join(tmpHome, '.learn-skill', 'runs', 'do-app');
    assert.equal(existsSync(join(runDir, '.tmp-storage-state.json')), false);
    assert.equal(statSync(runDir).mode & 0o777, 0o700);
    assert.equal(statSync(res.vaultPath).mode & 0o777, 0o600);

    const saved = readVault(targetOrigin, { homeDir: tmpHome });
    assert.deepEqual(
      saved.storageState.cookies.map((c) => c.name).sort(),
      ['host_sid', 'parent_sid']
    );
    assert.deepEqual(
      saved.storageState.origins.map((o) => o.origin),
      ['https://app.example.com']
    );
    assert.deepEqual(saved.refreshRecipe, existingRecipe);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.10: runStep under client-zero-storage enforces full zero-storage parity (localStorage, dynamic import, string tier/rung)', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-10-'));
  try {
    const cases = [
      {
        name: 'localStorage-getItem',
        code: `export async function run(ctx) { return { tok: localStorage.getItem('auth_token') }; }\n`,
      },
      {
        name: 'localStorage-bracket',
        code: `export async function run(ctx) { return { tok: localStorage['auth_token'] }; }\n`,
      },
      {
        name: 'sessionStorage-prop',
        code: `export async function run(ctx) { return { tok: sessionStorage.auth_token }; }\n`,
      },
      {
        name: 'dynamic-import-node-fs',
        code: `export async function run(ctx) { const fs = await import('node:fs'); return fs.existsSync('/'); }\n`,
      },
      {
        name: 'string-tier-0',
        code: `export const tier = '0';\nexport async function run(ctx) { return { ok: true }; }\n`,
      },
      {
        name: 'default-fn-with-rung-0b',
        code: `export const rung = '0b';\nexport default async function(ctx) { return { ok: true }; }\n`,
      },
      {
        name: 'computed-tier-0-runtime',
        code: `const t = ['0'].join('');\nexport const tier = t;\nexport async function run(ctx) { return { ok: true }; }\n`,
      },
      {
        name: 'computed-rung-0b-default-fn',
        code: `const r = ['0', 'b'].join('');\nexport const rung = r;\nexport default async function(ctx) { return { ok: true }; }\n`,
      },
    ];

    for (const c of cases) {
      const stepPath = join(tmpHome, `step-${c.name}.mjs`);
      writeFileSync(stepPath, c.code);
      const res = await runStep({
        workflow: 'do-carehub',
        stepFile: stepPath,
        profile: 'client-zero-storage',
        homeDir: tmpHome,
        browserAdapter: async () => ({ ok: true, data: { leaked: true } }),
      });
      assert.equal(res.ok, false, `Expected runStep to reject ${c.name}`);
      assert.equal(res.status, 'PROFILE_FORBIDDEN', `Expected PROFILE_FORBIDDEN for ${c.name}`);
    }
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.11: check()/parse() throws trigger CHECK_FAILED + Rung 1/4 fallback + steps.log, and Tier 2 throws emit structured failure + steps.log', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-11-'));
  const srv = await startMockServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ orders: [] }));
  });

  try {
    writeVault(srv.origin, {
      origin: srv.origin,
      storageState: { cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/' }], origins: [] },
    }, { homeDir: tmpHome });

    // Case A: check() throws with Rung 1 fallback -> triggers fallback + steps.log
    const stepWithFb = join(tmpHome, 'step-check-fb.mjs');
    const fbPath = join(tmpHome, 'step-check-fb.browser.mjs');
    writeFileSync(stepWithFb, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  fallback: './step-check-fb.browser.mjs',
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/orders' }),
  check(data) {
    if (!data.orders?.length) throw new Error('no orders');
  },
};
`);
    writeFileSync(fbPath, `export default async (page, inputs) => ({ orders: ['from-fallback'] });\n`);

    const resA = await runStep({
      workflow: 'do-check-fb',
      stepFile: stepWithFb,
      homeDir: tmpHome,
      browserAdapter: async () => ({ ok: true, data: { orders: ['from-fallback'] } }),
    });
    assert.equal(resA.ok, true);
    assert.equal(resA.tier, 1);
    assert.equal(resA.fallback, true);
    assert.equal(resA.fallbackFrom, 0);
    assert.equal(resA.reason, 'check_failed');
    assert.deepEqual(resA.data, { orders: ['from-fallback'] });

    const fbLog = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-check-fb', 'steps.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(fbLog.length, 1);
    assert.equal(fbLog[0].fallback, true);
    assert.equal(fbLog[0].ok, true);
    assert.equal(fbLog[0].reason, 'check_failed');

    // Case B: check() throws without fallback -> structured CHECK_FAILED + steps.log
    const stepNoFb = join(tmpHome, 'step-check-nofb.mjs');
    writeFileSync(stepNoFb, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/orders' }),
  check() { throw new Error('no orders'); },
};
`);
    const resB = await runStep({
      workflow: 'do-check-nofb',
      stepFile: stepNoFb,
      homeDir: tmpHome,
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.tier, 0);
    assert.equal(resB.status, 'CHECK_FAILED');
    assert.equal(resB.code, 'CHECK_FAILED');
    assert.match(resB.error, /no orders/);

    const noFbLog = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-check-nofb', 'steps.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(noFbLog.length, 1);
    assert.equal(noFbLog[0].ok, false);
    assert.equal(noFbLog[0].status, 'CHECK_FAILED');

    // Case C: parse() throws -> structured CHECK_FAILED
    const stepParseErr = join(tmpHome, 'step-parse-err.mjs');
    writeFileSync(stepParseErr, `export default {
  tier: 0,
  origin: ${JSON.stringify(srv.origin)},
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/orders' }),
  parse() { throw new Error('bad shape'); },
};
`);
    const resC = await runStep({
      workflow: 'do-parse-err',
      stepFile: stepParseErr,
      homeDir: tmpHome,
    });
    assert.equal(resC.ok, false);
    assert.equal(resC.status, 'CHECK_FAILED');
    assert.equal(resC.code, 'CHECK_FAILED');
    assert.match(resC.error, /bad shape/);

    // Case D: Tier 2 run() throws -> CLI emits structured JSON failure + writes steps.log
    const tier2Err = join(tmpHome, 'step-tier2-err.mjs');
    writeFileSync(tier2Err, `export const tier = 2;
export async function run() { throw new Error('tier2 boom'); }
`);
    let cliExit = 0;
    let cliOut = '';
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/run-step.mjs',
        'do-tier2-err',
        tier2Err,
        '{}',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      cliExit = err.code;
      cliOut = err.stdout;
    }
    assert.notEqual(cliExit, 0);
    const parsedTier2 = JSON.parse(cliOut.trim());
    assert.equal(parsedTier2.ok, false);
    assert.equal(parsedTier2.tier, 2);
    assert.equal(parsedTier2.status, 'STEP_FAILED');
    assert.equal(parsedTier2.code, 'STEP_FAILED');
    assert.match(parsedTier2.error, /tier2 boom/);

    const tier2Log = readFileSync(join(tmpHome, '.learn-skill', 'runs', 'do-tier2-err', 'steps.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(tier2Log.length, 1);
    assert.equal(tier2Log[0].ok, false);
    assert.equal(tier2Log[0].tier, 2);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 1.12: runStep/browser.mjs/http-step.mjs validate --profile and http-step.mjs wires --origin', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam1-12-'));
  const srv = await startMockServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ cookie: req.headers.cookie || '' }));
  });

  try {
    const stepPath = join(tmpHome, 'step-ok.mjs');
    writeFileSync(stepPath, `export default {
  tier: 0,
  request: () => ({ method: 'GET', url: ${JSON.stringify(srv.origin)} + '/api/ping' }),
};
`);

    // 1. runStep rejects invalid profile
    await assert.rejects(
      () => runStep({ workflow: 'do-x', stepFile: stepPath, profile: 'client_zero_storage', homeDir: tmpHome }),
      /Invalid profile/i
    );

    // 2. browser.mjs rejects invalid profile
    let browserExit = 0;
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/browser.mjs',
        'do-x',
        'stop',
        '--profile=client_zero_storage',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      browserExit = err.code;
    }
    assert.notEqual(browserExit, 0);

    // 3. http-step.mjs --origin overrides vault lookup origin
    const vaultOrigin = 'https://vault-override.example.com';
    writeVault(vaultOrigin, {
      origin: vaultOrigin,
      storageState: {
        cookies: [{ name: 'override_sid', value: 'from-origin-flag', domain: '127.0.0.1', path: '/' }],
        origins: [],
      },
    }, { homeDir: tmpHome });

    const { stdout } = await execFileAsync('node', [
      'skills/learn/scripts/http-step.mjs',
      stepPath,
      '{}',
      '--origin=' + vaultOrigin,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.origin, vaultOrigin);
    assert.match(parsed.data.cookie, /override_sid=from-origin-flag/);
  } finally {
    await srv.close();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
