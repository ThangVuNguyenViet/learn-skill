import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
      'skills/learn-api/scripts/package-workflow.mjs',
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

test('Seam 3.2: package-workflow emits browser.mjs start/stop and AUTH_REQUIRED recovery, and generates .prose.md when hasParallel is true', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-v2-seam3-4-'));
  try {
    // 1. Workflow with Rung 1 step + Rung 0b step emits browser.mjs start/stop and AUTH_REQUIRED recovery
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
      'skills/learn-api/scripts/package-workflow.mjs',
      '--spec',
      mixedSpecPath,
    ], { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    const mixedSkillMd = readFileSync(join(tmpHome, '.agents', 'skills', 'do-mixed-flow', 'SKILL.md'), 'utf8');
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow start https:\/\/portal\.example\.com/);
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow stop/);
    assert.match(mixedSkillMd, /AUTH_REQUIRED/);
    assert.match(mixedSkillMd, /browser\.mjs do-mixed-flow save-session/);

    // 2. Workflow with hasParallel: true generates do-<name>.prose.md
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
      'skills/learn-api/scripts/package-workflow.mjs',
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

test('Seam 3.3: packaging never overwrites an existing skill of the same name unless told to', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'learn-seam3-3-'));
  try {
    const own = join(tmpHome, '.claude', 'skills', 'do-weekly');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'SKILL.md'), 'my own steps');
    const specPath = join(tmpHome, 'spec.json');
    writeFileSync(specPath, JSON.stringify({
      name: 'weekly',
      steps: [{ id: 'a', title: 'A', rung: 2, code: 'export const tier = 2; export async function run() { return {}; }' }],
    }));
    const pack = (...flags) => execFileAsync('node', ['skills/learn-api/scripts/package-workflow.mjs', '--spec', specPath, ...flags],
      { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });

    await assert.rejects(pack(), (err) => JSON.parse(err.stdout).code === 'NAME_TAKEN');
    assert.equal(readFileSync(join(own, 'SKILL.md'), 'utf8'), 'my own steps');
    assert.equal(existsSync(join(tmpHome, '.agents', 'skills', 'do-weekly')), false);

    assert.equal(JSON.parse((await pack('--replace')).stdout).ok, true);
    assert.equal(lstatSync(own).isSymbolicLink(), true);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
