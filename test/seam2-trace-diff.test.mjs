import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function writeTraceFixture(dir, entries) {
  mkdirSync(join(dir, 'resources'), { recursive: true });
  const lines = entries.map((entry, idx) => {
    const req = { ...entry.request };
    const res = { ...entry.response };

    if (entry.requestBodyFileContent !== undefined) {
      const rel = `resources/req-${idx}.txt`;
      writeFileSync(join(dir, rel), entry.requestBodyFileContent);
      req.postData = { ...(req.postData || {}), _file: rel };
    }
    if (entry.responseBodyFileContent !== undefined) {
      const rel = `resources/res-${idx}.txt`;
      writeFileSync(join(dir, rel), entry.responseBodyFileContent);
      res.content = { ...(res.content || {}), _file: rel };
    }

    return JSON.stringify({
      type: 'resource-snapshot',
      snapshot: {
        pageref: entry.tab || 'page@1',
        startedDateTime: entry.at || `2026-11-22T10:00:0${idx}.000Z`,
        request: req,
        response: res,
      },
    });
  });
  writeFileSync(join(dir, 'trace.network'), lines.join('\n') + '\n');
}

test('Seam 2.1: trace-summary filters static/analytics noise and redacts headers, query params, bodies, and echoed tokens', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'learn-v2-seam2-1-'));
  const traceDir = join(tmpDir, 'trace-1');

  const secretCookie = 'sess_super_secret_cookie_98765';
  const secretBearer = 'jwt_super_secret_bearer_54321';
  const secretQueryTok = 'qry_secret_token_112233';
  const secretJsonTok = 'json_secret_access_445566';
  const secretPassword = 'MySecretPassword!99';
  const secretForm = 'form_secret_value_778899';

  try {
    writeTraceFixture(traceDir, [
      // Static JS asset -> filtered
      {
        request: { method: 'GET', url: 'https://seller.example.com/assets/app.bundle.js', headers: [] },
        response: { status: 200, headers: [], content: { mimeType: 'application/javascript' } },
      },
      // Static image -> filtered
      {
        request: { method: 'GET', url: 'https://seller.example.com/logo.png', headers: [] },
        response: { status: 200, headers: [], content: { mimeType: 'image/png' } },
      },
      // Analytics noise -> filtered
      {
        request: { method: 'POST', url: 'https://www.google-analytics.com/g/collect?v=2', headers: [] },
        response: { status: 204, headers: [], content: { mimeType: 'text/plain' } },
      },
      // Sentry noise -> filtered
      {
        request: { method: 'POST', url: 'https://o123.ingest.sentry.io/api/1/envelope/', headers: [] },
        response: { status: 200, headers: [], content: { mimeType: 'application/json' } },
      },
      // Real API call with secrets in headers, query, JSON body, and echoed tokens in response
      {
        request: {
          method: 'POST',
          url: `https://seller.example.com/api/orders/search?q=shoes&token=${secretQueryTok}`,
          headers: [
            { name: 'Cookie', value: `sid=${secretCookie}; theme=dark` },
            { name: 'Authorization', value: `Bearer ${secretBearer}` },
            { name: 'X-CSRF-Token', value: 'csrf_secret_header_000' },
            { name: 'Content-Type', value: 'application/json' },
          ],
          postData: { mimeType: 'application/json' },
        },
        requestBodyFileContent: JSON.stringify({
          shop: 'alpha',
          password: secretPassword,
          otp: '123456',
        }),
        response: {
          status: 200,
          headers: [
            { name: 'Set-Cookie', value: `sid=${secretCookie}; Path=/; HttpOnly` },
            { name: 'Content-Type', value: 'application/json' },
          ],
          content: { mimeType: 'application/json' },
        },
        responseBodyFileContent: JSON.stringify({
          access_token: secretJsonTok,
          debugNote: `using ${secretCookie}`,
          authNote: `auth=${secretBearer}`,
          queryNote: `tok=${secretQueryTok}`,
          items: [{ id: 'ord-1', name: 'Running Shoes' }],
        }),
      },
      // Inline form body + inline response text (no _file)
      {
        request: {
          method: 'POST',
          url: 'https://seller.example.com/api/webhook',
          headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
          postData: {
            mimeType: 'application/x-www-form-urlencoded',
            text: `shop=alpha&client_secret=${secretForm}`,
          },
        },
        response: {
          status: 200,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          content: {
            mimeType: 'application/json',
            text: JSON.stringify({ ok: true, tokNote: secretJsonTok, formNote: secretForm }),
          },
        },
      },
    ]);

    const { stdout } = await execFileAsync('node', ['skills/learn-api/scripts/trace-summary.mjs', traceDir], {
      encoding: 'utf8',
    });

    // None of the raw secrets may appear anywhere in stdout
    for (const secret of [secretCookie, secretBearer, secretQueryTok, secretJsonTok, secretPassword, secretForm, 'csrf_secret_header_000']) {
      assert.equal(stdout.includes(secret), false, `Secret leaked in trace-summary output: ${secret}`);
    }

    const summary = JSON.parse(stdout);
    assert.equal(summary.length, 2);
    assert.equal(summary[0].url, 'https://seller.example.com/api/orders/search?q=shoes&token=%5Bredacted%5D');
    assert.equal(summary[0].requestHeaders.cookie, '[redacted]');
    assert.equal(summary[0].requestHeaders.authorization, '[redacted]');
    assert.equal(summary[0].requestHeaders['x-csrf-token'], '[redacted]');

    const reqBody0 = JSON.parse(summary[0].requestBody);
    assert.equal(reqBody0.shop, 'alpha');
    assert.equal(reqBody0.password, '[redacted]');
    assert.equal(reqBody0.otp, '[redacted]');

    const resBody0 = JSON.parse(summary[0].responseBody);
    assert.equal(resBody0.access_token, '[redacted]');
    assert.equal(resBody0.debugNote, 'using [redacted]');
    assert.equal(resBody0.authNote, 'auth=[redacted]');
    assert.equal(resBody0.queryNote, 'tok=[redacted]');
    assert.deepEqual(resBody0.items, [{ id: 'ord-1', name: 'Running Shoes' }]);

    assert.match(summary[1].requestBody, /shop=alpha/);
    assert.match(summary[1].requestBody, /client_secret=\[redacted\]/);
    const resBody1 = JSON.parse(summary[1].responseBody);
    assert.equal(resBody1.tokNote, '[redacted]');
    assert.equal(resBody1.formNote, '[redacted]');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Seam 2.2: diff-samples redacts secrets, filters noise, and detects changing path, query, and body parameter slots', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'learn-v2-seam2-2-'));
  const dir1 = join(tmpDir, 'sample-1');
  const dir2 = join(tmpDir, 'sample-2');

  const secret1 = 'secret_cookie_sample_one_111';
  const secret2 = 'secret_cookie_sample_two_222';

  try {
    writeTraceFixture(dir1, [
      // Noise
      {
        request: { method: 'GET', url: 'https://seller.example.com/app.css', headers: [] },
        response: { status: 200, headers: [], content: { mimeType: 'text/css' } },
      },
      // Unchanged config call
      {
        request: { method: 'GET', url: 'https://seller.example.com/api/config', headers: [{ name: 'Cookie', value: 'sid=' + secret1 }] },
        response: { status: 200, headers: [], content: { mimeType: 'application/json', text: '{"version":1}' } },
      },
      // Parameterized API call (path segment + query param + nested JSON body)
      {
        request: {
          method: 'POST',
          url: 'https://seller.example.com/api/shops/shop-alpha/reports?date=2026-11-01&currency=VND&token=tok_secret_one_999',
          headers: [
            { name: 'Cookie', value: 'sid=' + secret1 },
            { name: 'Authorization', value: 'Bearer bearer_one_999999' },
            { name: 'Content-Type', value: 'application/json' },
          ],
          postData: {
            mimeType: 'application/json',
            text: JSON.stringify({
              filters: { region: 'vn', status: 'paid' },
              limit: 50,
              api_key: 'key_secret_one_888',
            }),
          },
        },
        response: {
          status: 200,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          content: { mimeType: 'application/json', text: JSON.stringify({ total: 100, shop: 'shop-alpha' }) },
        },
      },
      // Form-urlencoded call
      {
        request: {
          method: 'POST',
          url: 'https://seller.example.com/api/export',
          headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
          postData: {
            mimeType: 'application/x-www-form-urlencoded',
            text: 'format=csv&range=7d&secret=form_sec_111111',
          },
        },
        response: {
          status: 200,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          content: { mimeType: 'application/json', text: '{"job":"j1"}' },
        },
      },
    ]);

    writeTraceFixture(dir2, [
      // Noise
      {
        request: { method: 'GET', url: 'https://www.googletagmanager.com/gtm.js?id=GTM-1', headers: [] },
        response: { status: 200, headers: [], content: { mimeType: 'application/javascript' } },
      },
      // Unchanged config call
      {
        request: { method: 'GET', url: 'https://seller.example.com/api/config', headers: [{ name: 'Cookie', value: 'sid=' + secret2 }] },
        response: { status: 200, headers: [], content: { mimeType: 'application/json', text: '{"version":1}' } },
      },
      // Parameterized API call with sample 2 inputs
      {
        request: {
          method: 'POST',
          url: 'https://seller.example.com/api/shops/shop-beta/reports?date=2026-11-02&currency=VND&token=tok_secret_two_999',
          headers: [
            { name: 'Cookie', value: 'sid=' + secret2 },
            { name: 'Authorization', value: 'Bearer bearer_two_999999' },
            { name: 'Content-Type', value: 'application/json' },
          ],
          postData: {
            mimeType: 'application/json',
            text: JSON.stringify({
              filters: { region: 'sg', status: 'paid' },
              limit: 50,
              api_key: 'key_secret_two_888',
            }),
          },
        },
        response: {
          status: 200,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          content: { mimeType: 'application/json', text: JSON.stringify({ total: 250, shop: 'shop-beta' }) },
        },
      },
      // Form-urlencoded call
      {
        request: {
          method: 'POST',
          url: 'https://seller.example.com/api/export',
          headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
          postData: {
            mimeType: 'application/x-www-form-urlencoded',
            text: 'format=xlsx&range=7d&secret=form_sec_222222',
          },
        },
        response: {
          status: 200,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          content: { mimeType: 'application/json', text: '{"job":"j2"}' },
        },
      },
    ]);

    const { stdout } = await execFileAsync('node', ['skills/learn-api/scripts/diff-samples.mjs', dir1, dir2], {
      encoding: 'utf8',
    });

    for (const s of [secret1, secret2, 'tok_secret_one_999', 'tok_secret_two_999', 'bearer_one_999999', 'key_secret_one_888', 'form_sec_111111']) {
      assert.equal(stdout.includes(s), false, `Secret leaked in diff-samples output: ${s}`);
    }

    const diff = JSON.parse(stdout);
    assert.equal(diff.unchangedCount, 1);
    assert.equal(diff.candidates.length, 2);

    const reportCand = diff.candidates.find((c) => c.urlTemplate.includes('/reports'));
    assert.ok(reportCand);
    assert.equal(reportCand.responseChanged, true);

    const pathSlot = reportCand.slots.find((s) => s.location === 'path');
    assert.deepEqual({ sample1: pathSlot.sample1, sample2: pathSlot.sample2 }, { sample1: 'shop-alpha', sample2: 'shop-beta' });

    const querySlot = reportCand.slots.find((s) => s.location === 'query' && s.name === 'date');
    assert.deepEqual({ sample1: querySlot.sample1, sample2: querySlot.sample2 }, { sample1: '2026-11-01', sample2: '2026-11-02' });
    assert.equal(reportCand.slots.some((s) => s.name === 'currency'), false);
    assert.equal(reportCand.slots.some((s) => s.name === 'token'), false);

    const bodySlot = reportCand.slots.find((s) => s.location === 'body' && s.path === 'filters.region');
    assert.deepEqual({ sample1: bodySlot.sample1, sample2: bodySlot.sample2 }, { sample1: 'vn', sample2: 'sg' });
    assert.equal(reportCand.slots.some((s) => s.path === 'api_key'), false);

    const exportCand = diff.candidates.find((c) => c.urlTemplate.includes('/export'));
    assert.ok(exportCand);
    const formSlot = exportCand.slots.find((s) => s.location === 'body' && s.format === 'form' && s.name === 'format');
    assert.deepEqual({ sample1: formSlot.sample1, sample2: formSlot.sample2 }, { sample1: 'csv', sample2: 'xlsx' });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
