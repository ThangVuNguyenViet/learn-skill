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
