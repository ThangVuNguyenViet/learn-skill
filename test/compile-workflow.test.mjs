import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileWorkflow, describeGraph, toMermaid, writeBundle } from '../skills/learn/scripts/compile-workflow.mjs';
import { parseYaml } from '../skills/learn/scripts/workflow-yaml.mjs';
import { validateZeroStorageBundle } from '../skills/learn/scripts/validate-zero-storage.mjs';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'tiktok-shop');
const CLI = join(HERE, '..', 'skills', 'learn', 'scripts', 'compile-workflow.mjs');
const yamlText = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8');
const compile = (text = yamlText) => compileWorkflow(text, { baseDir: FIXTURE });
const tmp = () => mkdtempSync(join(tmpdir(), 'learn-yaml-graph-'));

// A small valid workflow to mutate in rejection tests.
const base = (extraStep = '', top = '') => `id: demo
title: {vi: "Mẫu", en: "Demo"}
version: "1.0.0"
platform: demo
entry: https://example.com/
stuckHelp: connections/guide/stuck
outputs: [appId]
${top}steps:
  - id: sign-in
    guide: sign-in
    kind: pause
    title: {vi: "Đăng nhập", en: "Sign in"}
    gate: {reason: login, prompt: {vi: "Đăng nhập rồi tiếp tục", en: "Sign in, then continue"}}
${extraStep}`;
const open = (id, extra = '') => `  - id: ${id}
    guide: ${id}
    kind: navigate
    title: {vi: "Mở trang", en: "Open the page"}
${extra}`;
const rules = (r) => r.errors.map((e) => e.rule);

test('TikTok Shop yaml compiles to the shipped workflow.json, plus the one intended change: a gate on the invite step', () => {
  const r = compile();
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const shipped = JSON.parse(readFileSync(join(FIXTURE, 'expected', 'workflow.json'), 'utf8'));
  const invite = r.workflow.steps.find((s) => s.id === 'invite');
  assert.equal(invite.pauseGate, 'legal');
  assert.match(invite.pausePrompt.en, /send the invitation/);
  // Apply the same change to the shipped manifest: everything else must match byte for byte.
  const patched = structuredClone(shipped);
  const target = patched.steps.find((s) => s.id === 'invite');
  const { id, guideStepId, file, rung, title, titleI18n, targetUrl, ...rest } = target;
  target.pauseGate = invite.pauseGate;
  target.pausePrompt = invite.pausePrompt;
  const ordered = {};
  for (const k of Object.keys(invite)) ordered[k] = target[k];
  patched.steps[patched.steps.indexOf(target)] = ordered;
  assert.equal(JSON.stringify(r.workflow, null, 2), JSON.stringify(patched, null, 2));
});

test('compiled bundle passes validate-zero-storage and carries graph.json, never code, in labels', () => {
  const dir = tmp();
  try {
    const r = compile();
    const report = writeBundle(r, dir, { mermaid: true });
    assert.deepEqual(report.violations, []);
    assert.equal(validateZeroStorageBundle(dir).ok, true);
    for (const f of ['workflow.json', 'graph.json', 'graph.mmd', 'step-register-otp.mjs', 'step-authorize.mjs']) assert.ok(existsSync(join(dir, f)), f);
    const graph = JSON.parse(readFileSync(join(dir, 'graph.json'), 'utf8'));
    assert.equal(graph.nodes.length, 7);
    assert.equal(graph.edges.length, 6);
    assert.deepEqual(graph.nodes[0], { id: 'register-login', label: { vi: 'Đăng nhập TikTok Shop Partner Center', en: 'Sign in to TikTok Shop Partner Center' }, kind: 'navigate', guideStepId: 'register', gate: 'login' });
    const labels = JSON.stringify(graph.nodes.map((n) => n.label)) + readFileSync(join(dir, 'graph.mmd'), 'utf8');
    assert.doesNotMatch(labels, /\.mjs|step-|=>|querySelector|document\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI writes the bundle, and --explain prints plain words', async () => {
  const dir = tmp();
  try {
    const { stdout } = await run('node', [CLI, join(FIXTURE, 'workflow.yaml'), '--out', dir]);
    assert.equal(JSON.parse(stdout).ok, true);
    const { stdout: words } = await run('node', [CLI, join(FIXTURE, 'workflow.yaml'), '--explain']);
    assert.match(words, /^1\. Sign in to TikTok Shop Partner Center\. You sign in yourself\.$/m);
    assert.doesNotMatch(words, /\.mjs|step-|\.\./);
    const { stdout: vi } = await run('node', [CLI, join(FIXTURE, 'workflow.yaml'), '--explain', '--lang', 'vi']);
    assert.match(vi, /Bạn tự đăng nhập/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI exits 1 and names the rule when the yaml is invalid', async () => {
  const dir = tmp();
  try {
    const bad = join(dir, 'workflow.yaml');
    writeFileSync(bad, base('').replace('outputs: [appId]', 'outputs: [cookies]'));
    await assert.rejects(run('node', [CLI, bad, '--check']), (e) => e.code === 1 && /forbidden-output/.test(e.stderr));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('schema rejects cookie, session and token capture fields and outputs', () => {
  const field = compile(base('', 'cookies: [a]\n'));
  assert.ok(rules(field).includes('forbidden-field'));
  const stepField = compile(base(open('next-page', '    storageState: yes\n')));
  assert.ok(rules(stepField).includes('forbidden-field'));
  const out = compile(base(open('read-it', '    outputs: [sessionToken]\n')));
  assert.ok(rules(out).includes('forbidden-output'));
  const unofficial = compile(base('').replace('outputs: [appId]', 'outputs: [appId, shopName]'));
  assert.ok(rules(unofficial).includes('forbidden-output'));
  const nonRead = compile(base(open('go', '    outputs: [appId]\n')));
  assert.ok(rules(nonRead).includes('forbidden-output'));
  const unknown = compile(base(open('go', '    colour: red\n')));
  assert.ok(rules(unknown).includes('unknown-field'));
});

test('validator rejects an unreachable step and a dangling edge', () => {
  const orphan = compile(base(open('go', '    next: \n') + open('lost')));
  assert.deepEqual(rules(orphan), ['unreachable-step']);
  assert.match(orphan.errors[0].message, /"lost"/);
  const dangling = compile(base(open('go', '    next: nowhere\n')));
  assert.ok(rules(dangling).includes('dangling-edge'));
});

test('validator rejects an irreversible step with no pause gate before it', () => {
  const noGate = compile(base(open('delete-it', '    irreversible: true\n')).replace(/    gate:.*\n/, '').replace('kind: pause', 'kind: navigate'));
  assert.ok(rules(noGate).includes('missing-gate'), JSON.stringify(noGate.errors));
  // gate on the step itself, or on every route before it, is fine
  const own = compile(base(open('delete-it', '    irreversible: true\n    gate: {reason: legal-choice, prompt: {vi: "Xác nhận", en: "Confirm"}}\n')));
  assert.equal(own.ok, true, JSON.stringify(own.errors));
  const after = compile(base(open('delete-it', '    irreversible: true\n')));
  assert.equal(after.ok, true, JSON.stringify(after.errors));
});

test('a branch that skips the gate before an irreversible step is rejected', () => {
  const text = base(`  - id: choose
    guide: choose
    kind: navigate
    title: {vi: "Chọn", en: "Choose"}
    branches:
      - {when: {vi: "Có tài khoản", en: "Has an account"}, to: delete-it}
      - {when: {vi: "Chưa có", en: "No account"}, to: sign-up}
  - id: sign-up
    guide: sign-up
    kind: pause
    title: {vi: "Đăng ký", en: "Sign up"}
    gate: {reason: otp, prompt: {vi: "Nhập mã", en: "Enter the code"}}
    next: delete-it
  - id: delete-it
    guide: delete-it
    kind: navigate
    irreversible: true
    title: {vi: "Xóa", en: "Delete"}
`).replace(/    gate: \{reason: login.*\n/, '').replace('kind: pause\n    title: {vi: "Đăng nhập"', 'kind: navigate\n    title: {vi: "Đăng nhập"');
  assert.ok(rules(compile(text)).includes('missing-gate'), JSON.stringify(compile(text).errors));
});

test('validator rejects secrets and code in labels and prompts', () => {
  const secretLabel = compile(base(open('go', '').replace('Open the page', 'Use password=hunter2secret')));
  assert.ok(rules(secretLabel).includes('secret-in-label'));
  const jwt = compile(base(open('go', '').replace('Open the page', 'Paste eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc')));
  assert.ok(rules(jwt).includes('secret-in-label'));
  const longToken = compile(base(open('go', '').replace('Open the page', 'Key 9f8e7d6c5b4a39281706f5e4d3c2b1a0')));
  assert.ok(rules(longToken).includes('secret-in-label'));
  for (const bad of ['Run step-login.mjs', 'Call document.querySelector now', 'Use () => click', 'Read data-testid', 'Set appId', 'Open https://x.example.com']) {
    const r = compile(base(open('go', '').replace('Open the page', bad)));
    assert.ok(rules(r).includes('code-in-label'), bad);
  }
  const prompt = compile(base('').replace('Sign in, then continue', 'Copy token=abc123def456 first'));
  assert.ok(rules(prompt).includes('secret-in-label'));
  const plain = compile(base(open('go', '').replace('Open the page', 'Read App key, App secret, and Service ID')));
  assert.equal(plain.ok, true, JSON.stringify(plain.errors));
});

test('fill, click and read steps need a module; modules must stay inside the folder and pass the zero-storage rules', () => {
  const noModule = compile(base(open('go', '').replace('kind: navigate', 'kind: fill')));
  assert.ok(rules(noModule).includes('missing-module'));
  const escape = compile(base(open('go', '    module: ../outside.mjs\n')));
  assert.ok(rules(escape).includes('schema'));
  const missing = compile(base(open('go', '    module: modules/absent.mjs\n')), { baseDir: FIXTURE });
  assert.ok(rules(missing).includes('missing-module'));

  const dir = tmp();
  try {
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(join(dir, 'modules', 'register-login.mjs'), "export async function run() { return { cookie: document.cookie }; }\n");
    const r = compileWorkflow(yamlText, { baseDir: dir });
    assert.ok(rules(r).includes('no-cookie-or-token-exfiltration'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a branching workflow keeps its edges in graph.json and next/branches in workflow.json', () => {
  const r = compile(base(`  - id: choose
    guide: choose
    kind: navigate
    title: {vi: "Chọn", en: "Choose"}
    branches:
      - {when: {vi: "Có tài khoản", en: "Has an account"}, to: sign-up}
      - {when: {vi: "Chưa có", en: "No account"}, to: finish}
  - id: sign-up
    guide: sign-up
    kind: navigate
    title: {vi: "Đăng ký", en: "Sign up"}
  - id: finish
    guide: finish
    kind: navigate
    title: {vi: "Xong", en: "Finish"}
`));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.graph.edges.find((e) => e.to === 'finish' && e.from === 'choose'), { from: 'choose', to: 'finish', label: { vi: 'Chưa có', en: 'No account' } });
  assert.deepEqual(r.workflow.steps[1].branches, [{ to: 'sign-up' }, { to: 'finish' }]);
  assert.match(toMermaid(r.graph), /-->\|"No account"\|/);
  assert.match(describeGraph(r.graph), /Then: Has an account \(go to step 3\); No account \(go to step 4\)\./);
});

test('a step without guide is rejected, and a graph node without guideStepId fails the bundle check', () => {
  const r = compile(base().replace('    guide: sign-in\n', ''));
  assert.equal(r.ok, false);
  assert.ok(rules(r).includes('schema'));
  const ok = compile();
  const dir = tmp();
  try {
    writeBundle(ok, dir);
    const p = join(dir, 'graph.json');
    const g = JSON.parse(readFileSync(p, 'utf8'));
    assert.ok(g.nodes.every((n) => typeof n.guideStepId === 'string'));
    delete g.nodes[0].guideStepId;
    writeFileSync(p, JSON.stringify(g));
    assert.ok(validateZeroStorageBundle(dir).violations.some((v) => v.rule === 'missing-guide-step-id'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('personal-mode graph labels use plain words, not rung or tier names', async () => {
  const home = tmp();
  try {
    const spec = { name: 'plain-graph', title: 'Plain graph', description: 'Use for "plain graph".', profile: 'personal', origin: 'https://ads.example.com', hasParallel: false, parameters: [], returns: [],
      steps: [{ id: 'fetch', title: 'Fetch the numbers', rung: '0b', mutates: false, code: "export default { tier: 0, origin: 'https://ads.example.com', request: () => ({ method: 'GET', url: 'https://ads.example.com/a' }) };\n" },
              { id: 'post', title: 'Post the summary', rung: 4, mutates: true, code: 'export default async (page) => {};\n' }] };
    const specPath = join(home, 'spec.json');
    writeFileSync(specPath, JSON.stringify(spec));
    await run('node', [join(HERE, '..', 'skills', 'learn', 'scripts', 'package-workflow.mjs'), '--spec', specPath], { env: { ...process.env, HOME: home } });
    const skill = readFileSync(join(home, '.agents', 'skills', 'do-plain-graph', 'SKILL.md'), 'utf8');
    const graph = skill.match(/```mermaid[\s\S]*?```/)[0];
    assert.match(graph, /Fetch the numbers \(instant\)/);
    assert.match(graph, /Post the summary \(clicks in Chrome · asks first\)/);
    assert.doesNotMatch(graph, /Tier|api-anything|fallback|In-page/i);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the yaml parser handles quotes, flow collections, comments and rejects unsupported syntax', () => {
  assert.deepEqual(parseYaml("a: 'it''s' # note\nb: {x: \"1: 2\", y: [p, q]}\nc:\n  - k: v\n    n: 2\n  - plain\n"), { a: "it's", b: { x: '1: 2', y: ['p', 'q'] }, c: [{ k: 'v', n: 2 }, 'plain'] });
  assert.throws(() => parseYaml('a: &anchor 1'), /unsupported/);
  assert.throws(() => parseYaml('a: 1\na: 2'), /duplicate key/);
  assert.throws(() => parseYaml('a: |\n  text'), /unsupported/);
  assert.throws(() => parseYaml('__proto__: 1'), /not allowed/);
});
