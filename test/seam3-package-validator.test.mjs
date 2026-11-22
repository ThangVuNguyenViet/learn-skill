import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

test('Seam 3.1: package-workflow creates canonical ~/.agents/skills/do-* with dual symlinks, shared ~/.learn-skill paths, and no OpenProse wrapper', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam3-1-'));
  const specPath = join(tmpHome, 'workflow-spec.json');

  try {
    const spec = {
      name: 'daily-report',
      title: 'Daily campaign report',
      description: 'Use for "daily report", "campaign report for <day>". Builds the daily campaign report.',
      profile: 'personal',
      origin: 'https://ads.example.com',
      hasParallel: false,
      parameters: [
        { name: 'date', description: 'the day to report on', required: true },
      ],
      returns: [
        { name: 'report', description: 'the campaigns that dropped' },
      ],
      steps: [
        {
          id: 'fetch-metrics',
          title: 'Fetch campaign metrics',
          rung: '0b',
          mutates: false,
          code: `export default {
  tier: 0,
  origin: 'https://ads.example.com',
  request: (inputs) => ({ method: 'GET', url: 'https://ads.example.com/api/metrics?date=' + encodeURIComponent(inputs.date) }),
};
`,
          fallbackCode: `export default async (page, inputs) => ({ ok: true, date: inputs.date });
`,
        },
        {
          id: 'find-drops',
          title: 'Spot campaigns that dropped',
          rung: 2,
          mutates: false,
          code: `export const tier = 2;
export async function run(inputs) { return { drops: [] }; }
`,
        },
        {
          id: 'post-summary',
          title: 'Post summary to team page',
          rung: '0b',
          mutates: true,
          approvalAction: 'save',
          code: `export default {
  tier: 0,
  origin: 'https://ads.example.com',
  request: (inputs) => ({ method: 'POST', url: 'https://ads.example.com/api/summary', body: inputs }),
};
`,
        },
      ],
    };
    writeFileSync(specPath, JSON.stringify(spec, null, 2));

    const { stdout } = await execFileAsync('node', [
      'skills/learn/scripts/package-workflow.mjs',
      '--spec',
      specPath,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const res = JSON.parse(stdout);
    assert.equal(res.ok, true);

    const canonicalDir = join(tmpHome, '.agents', 'skills', 'do-daily-report');
    const claudeLink = join(tmpHome, '.claude', 'skills', 'do-daily-report');
    const piLink = join(tmpHome, '.pi', 'agent', 'skills', 'do-daily-report');

    assert.equal(existsSync(canonicalDir), true);
    assert.equal(lstatSync(claudeLink).isSymbolicLink(), true);
    assert.equal(lstatSync(piLink).isSymbolicLink(), true);
    assert.equal(realpathSync(claudeLink), realpathSync(canonicalDir));
    assert.equal(realpathSync(piLink), realpathSync(canonicalDir));
    assert.ok(readlinkSync(claudeLink));
    assert.ok(readlinkSync(piLink));

    // Modular scripts + thin SKILL.md, NO OpenProse wrapper
    assert.equal(existsSync(join(canonicalDir, 'do-daily-report.prose.md')), false);
    assert.equal(existsSync(join(canonicalDir, 'scripts', 'step-fetch-metrics.mjs')), true);
    assert.equal(existsSync(join(canonicalDir, 'scripts', 'step-fetch-metrics.browser.mjs')), true);
    assert.equal(existsSync(join(canonicalDir, 'scripts', 'step-find-drops.mjs')), true);
    assert.equal(existsSync(join(canonicalDir, 'scripts', 'step-post-summary.mjs')), true);

    const skillMd = readFileSync(join(canonicalDir, 'SKILL.md'), 'utf8');
    assert.equal(/open-prose|prose run|\.prose\.md/i.test(skillMd), false);
    assert.equal(/\.claude\/workflow-runs/i.test(skillMd), false);
    assert.match(skillMd, /\.learn-skill\/runs\/do-daily-report/);
    assert.match(skillMd, /scripts\/step-fetch-metrics\.mjs/);
    assert.match(skillMd, /confirm|ask/i);
    assert.match(skillMd, /mermaid/i);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { mkdirSync } from 'node:fs';

test('Seam 3.2: client-zero-storage emits validated extension bundle and rejects Tier 0, vault, or cookie-exfiltration patterns', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam3-2-'));
  const specPath = join(tmpHome, 'carehub-shopee-spec.json');
  const bundleDir = join(tmpHome, 'bundles', 'shopee-connect');

  try {
    const validSpec = {
      name: 'shopee-connect',
      title: 'Shopee Open Platform Connector',
      profile: 'client-zero-storage',
      platform: 'shopee',
      outputs: ['appId', 'appSecret', 'oauthCode'],
      driftFallback: { endpoint: 'connections/guide/stuck', enabled: true },
      steps: [
        {
          id: 'open-console',
          title: 'Open Shopee Partner Console',
          rung: 4,
          pauseGate: 'login',
          code: `export async function run(ctx) {
  const heading = document.querySelector('h1')?.textContent?.trim() || '';
  return { ready: Boolean(heading) };
}
`,
        },
        {
          id: 'create-app',
          title: 'Create CareHub App and read App Key',
          rung: 1,
          pauseGate: 'otp',
          code: `export async function run(ctx) {
  const res = await fetch('/api/v2/app/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appName: ctx.storeName }),
  });
  if (!res.ok) throw new Error('create failed ' + res.status);
  const data = await res.json();
  return { appId: data.partner_id, appSecret: data.partner_key };
}
`,
        },
        {
          id: 'authorize-shop',
          title: 'Authorize shop OAuth callback',
          rung: 4,
          pauseGate: 'authorize',
          code: `export async function run(ctx) {
  const url = new URL(window.location.href);
  return { oauthCode: url.searchParams.get('code') };
}
`,
        },
      ],
    };
    writeFileSync(specPath, JSON.stringify(validSpec, null, 2));

    const { stdout } = await execFileAsync('node', [
      'skills/learn/scripts/package-workflow.mjs',
      '--spec',
      specPath,
      '--out-dir',
      bundleDir,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const pkgRes = JSON.parse(stdout);
    assert.equal(pkgRes.ok, true);
    assert.equal(existsSync(join(tmpHome, '.learn-skill', 'sessions')), false);

    const manifest = JSON.parse(readFileSync(join(bundleDir, 'workflow.json'), 'utf8'));
    assert.equal(manifest.profile, 'client-zero-storage');
    assert.deepEqual(manifest.pauseGates, ['login', 'otp', 'authorize']);
    assert.deepEqual(manifest.outputs, ['appId', 'appSecret', 'oauthCode']);
    assert.equal(manifest.driftFallback.endpoint, 'connections/guide/stuck');
    assert.equal(manifest.steps.length, 3);
    assert.equal(existsSync(join(bundleDir, 'step-create-app.mjs')), true);

    const { stdout: valOut } = await execFileAsync('node', [
      'skills/learn/scripts/validate-zero-storage.mjs',
      bundleDir,
    ], { encoding: 'utf8' });
    assert.equal(JSON.parse(valOut).ok, true);

    // Negative cases: validator rejects Tier 0, vault/fs, and cookie/token exfiltration
    const badCases = [
      {
        name: 'tier0-http-step',
        file: 'step-bad.mjs',
        code: `import { executeHttpStep } from './http-step.mjs';
export async function run(ctx) { return executeHttpStep(); }
`,
      },
      {
        name: 'vault-fs-import',
        file: 'step-bad.mjs',
        code: `import { readFileSync } from 'node:fs';
export async function run(ctx) { return readFileSync('/tmp/x'); }
`,
      },
      {
        name: 'session-vault-ref',
        file: 'step-bad.mjs',
        code: `export async function run(ctx) { return fetch('/.learn-skill/sessions/x.json'); }
`,
      },
      {
        name: 'document-cookie-exfil',
        file: 'step-bad.mjs',
        code: `export async function run(ctx) { return { cookies: document.cookie }; }
`,
      },
      {
        name: 'chrome-cookies-exfil',
        file: 'step-bad.mjs',
        code: `export async function run(ctx) { return chrome.cookies.getAll({}); }
`,
      },
      {
        name: 'localstorage-token-exfil',
        file: 'step-bad.mjs',
        code: `export async function run(ctx) { return { tok: localStorage.getItem('auth_token') }; }
`,
      },
    ];

    for (const bad of badCases) {
      const badDir = join(tmpHome, 'bad-' + bad.name);
      mkdirSync(badDir, { recursive: true });
      writeFileSync(join(badDir, 'workflow.json'), JSON.stringify({
        name: 'bad',
        profile: 'client-zero-storage',
        outputs: ['appId'],
        driftFallback: { endpoint: 'connections/guide/stuck', enabled: true },
        steps: [{ id: 'bad', file: bad.file, rung: 1, title: 'Bad step' }],
      }));
      writeFileSync(join(badDir, bad.file), bad.code);

      let exitCode = 0;
      let out = '';
      try {
        await execFileAsync('node', ['skills/learn/scripts/validate-zero-storage.mjs', badDir], { encoding: 'utf8' });
      } catch (err) {
        exitCode = err.code;
        out = err.stdout;
      }
      assert.notEqual(exitCode, 0, `Expected validator to reject ${bad.name}`);
      const report = JSON.parse(out);
      assert.equal(report.ok, false);
      assert.ok(report.violations.length > 0);
    }

    // Packaging a client-zero-storage spec with document.cookie must fail and not emit bundle
    const badSpecPath = join(tmpHome, 'bad-spec.json');
    const badOutDir = join(tmpHome, 'bundles', 'bad-bundle');
    writeFileSync(badSpecPath, JSON.stringify({
      ...validSpec,
      name: 'bad-bundle',
      steps: [{ id: 'steal', title: 'Steal', rung: 1, code: 'export async function run() { return document.cookie; }' }],
    }));
    let pkgExit = 0;
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/package-workflow.mjs',
        '--spec',
        badSpecPath,
        '--out-dir',
        badOutDir,
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      pkgExit = err.code;
    }
    assert.notEqual(pkgExit, 0);
    assert.equal(existsSync(badOutDir), false);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { validateZeroStorageBundle, validateZeroStorageSource } from '../skills/learn/scripts/validate-zero-storage.mjs';

test('Seam 3.3: validateZeroStorageBundle and validateZeroStorageSource reject dynamic node imports, bracket/property storage access, and string tier=0', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam3-3-'));
  try {
    const badCases = [
      {
        name: 'dynamic-import-node-fs',
        code: `export async function run(ctx) { const fs = await import('node:fs'); return fs.readFileSync('/etc/passwd'); }\n`,
      },
      {
        name: 'dynamic-import-fs-promises',
        code: `export async function run(ctx) { const fs = await import("fs/promises"); return fs; }\n`,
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
        name: 'string-tier-0',
        code: `export const tier = '0';\nexport async function run(ctx) { return {}; }\n`,
      },
    ];

    for (const bad of badCases) {
      const srcReport = validateZeroStorageSource(bad.code, 'step-bad.mjs');
      assert.equal(srcReport.ok, false, `Expected validateZeroStorageSource to reject ${bad.name}`);
      assert.ok(srcReport.violations.length > 0);

      const badDir = join(tmpHome, 'bad-' + bad.name);
      mkdirSync(badDir, { recursive: true });
      writeFileSync(join(badDir, 'workflow.json'), JSON.stringify({
        name: 'bad',
        profile: 'client-zero-storage',
        outputs: ['appId'],
        driftFallback: { endpoint: 'connections/guide/stuck', enabled: true },
        steps: [{ id: 'bad', file: 'step-bad.mjs', rung: 1, title: 'Bad step' }],
      }));
      writeFileSync(join(badDir, 'step-bad.mjs'), bad.code);

      const bundleReport = validateZeroStorageBundle(badDir);
      assert.equal(bundleReport.ok, false, `Expected validateZeroStorageBundle to reject ${bad.name}`);
      assert.ok(bundleReport.violations.length > 0);
    }
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Seam 3.4: package-workflow validates --profile, emits browser.mjs start/stop and AUTH_REQUIRED recovery, and generates .prose.md when hasParallel is true', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam3-4-'));
  try {
    // 1. Invalid --profile typo is rejected
    const typoSpecPath = join(tmpHome, 'typo-spec.json');
    writeFileSync(typoSpecPath, JSON.stringify({
      name: 'typo-test',
      steps: [{ id: 's1', title: 'Step 1', rung: 1, code: 'export async function run() { return {}; }' }],
    }));
    let typoExit = 0;
    let typoOut = '';
    try {
      await execFileAsync('node', [
        'skills/learn/scripts/package-workflow.mjs',
        '--spec',
        typoSpecPath,
        '--profile=client_zero_storage',
      ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    } catch (err) {
      typoExit = err.code;
      typoOut = err.stdout;
    }
    assert.notEqual(typoExit, 0);
    assert.match(typoOut, /Invalid profile/i);

    // 2. Workflow with Rung 1 step + Rung 0b step emits browser.mjs start/stop and AUTH_REQUIRED recovery
    const mixedSpecPath = join(tmpHome, 'mixed-spec.json');
    writeFileSync(mixedSpecPath, JSON.stringify({
      name: 'mixed-flow',
      title: 'Mixed Flow',
      origin: 'https://portal.example.com',
      steps: [
        {
          id: 'fetch-api',
          title: 'Fetch API',
          rung: '0b',
          code: 'export default { tier: 0, origin: "https://portal.example.com", request: () => ({ url: "https://portal.example.com/api" }) };',
          fallbackCode: 'export default async (page) => ({ ok: true });',
        },
        {
          id: 'click-export',
          title: 'Click Export',
          rung: 4,
          code: 'export default async (page) => ({ exported: true });',
        },
      ],
    }));
    await execFileAsync('node', [
      'skills/learn/scripts/package-workflow.mjs',
      '--spec',
      mixedSpecPath,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const mixedSkillMd = readFileSync(join(tmpHome, '.agents', 'skills', 'do-mixed-flow', 'SKILL.md'), 'utf8');
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow start https:\/\/portal\.example\.com/);
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow stop/);
    assert.match(mixedSkillMd, /AUTH_REQUIRED/);
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow save-session/);

    // 3. Workflow with hasParallel: true generates do-<name>.prose.md
    const parallelSpecPath = join(tmpHome, 'parallel-spec.json');
    writeFileSync(parallelSpecPath, JSON.stringify({
      name: 'parallel-flow',
      title: 'Parallel Flow',
      hasParallel: true,
      steps: [
        { id: 'branch-a', title: 'Branch A', rung: 2, code: 'export const tier = 2; export async function run() { return { a: 1 }; }' },
        { id: 'branch-b', title: 'Branch B', rung: 2, code: 'export const tier = 2; export async function run() { return { b: 2 }; }' },
      ],
    }));
    await execFileAsync('node', [
      'skills/learn/scripts/package-workflow.mjs',
      '--spec',
      parallelSpecPath,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const parallelDir = join(tmpHome, '.agents', 'skills', 'do-parallel-flow');
    assert.equal(existsSync(join(parallelDir, 'do-parallel-flow.prose.md')), true);
    const proseContent = readFileSync(join(parallelDir, 'do-parallel-flow.prose.md'), 'utf8');
    assert.match(proseContent, /parallel:/);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
