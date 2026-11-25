#!/usr/bin/env node
// workflow.yaml -> workflow.json + step modules (runner bundle) + graph.json (+ optional Mermaid).
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlError } from './workflow-yaml.mjs';
import { buildEdges, GATE_TO_MANIFEST, validateGraph, validateWorkflowSpec } from './workflow-schema.mjs';
import { validateZeroStorageBundle, validateZeroStorageSource } from './validate-zero-storage.mjs';

const DEFAULT_RUNG = 4;

function generatedModule(step, entryUrl) {
  const host = step.expects?.host ?? new URL(step.url ?? entryUrl).hostname;
  const selectors = step.expects?.selectors ?? [];
  const lines = ['export async function run() {', "  const host = window.location?.hostname ?? '';"];
  lines.push(`  if (!host.includes(${JSON.stringify(host)})) {`);
  lines.push(`    throw new Error(${JSON.stringify(`Expected a ${host} tab`)} + (host ? ', got ' + host : ''));`);
  lines.push('  }');
  for (const sel of selectors) {
    lines.push(`  if (!document.querySelector(${JSON.stringify(sel)})) {`);
    lines.push(`    throw new Error(${JSON.stringify(`The page is not ready: ${sel} is missing`)});`);
    lines.push('  }');
  }
  const result = (step.outputs ?? []).map((o) => `${o}: true`).join(', ');
  lines.push(`  return { ${result} };`, '}', '');
  return lines.join('\n');
}

function manifestStep(step, doc) {
  const out = { id: step.id };
  out.guideStepId = step.guide;
  out.file = `step-${step.id}.mjs`;
  out.rung = step.rung ?? DEFAULT_RUNG;
  out.title = step.title.en;
  out.titleI18n = { en: step.title.en, vi: step.title.vi };
  out.pauseGate = step.gate ? GATE_TO_MANIFEST[step.gate.reason] : null;
  if (step.gate) out.pausePrompt = { en: step.gate.prompt.en, vi: step.gate.prompt.vi };
  out.targetUrl = step.url ?? doc.entry;
  out.inputs = step.inputs ?? [];
  out.outputs = step.outputs ?? [];
  out.driftFallback = { endpoint: doc.stuckHelp, enabled: step.stuckHelp !== false };
  if (step.branches) out.branches = step.branches.map((b) => ({ to: b.to }));
  else if (Object.prototype.hasOwnProperty.call(step, 'next')) out.next = step.next;
  return out;
}

function buildGraph(doc, edges) {
  return {
    version: 1,
    id: doc.id,
    title: { vi: doc.title.vi, en: doc.title.en },
    start: doc.steps[0].id,
    nodes: doc.steps.map((s) => {
      const node = { id: s.id, label: { vi: s.title.vi, en: s.title.en }, kind: s.kind, guideStepId: s.guide };
      if (s.gate) node.gate = s.gate.reason;
      return node;
    }),
    edges,
  };
}

export function toMermaid(graph, lang = 'en') {
  const name = (id) => 'n_' + id.replace(/[^A-Za-z0-9]/g, '_');
  const text = (s) => s.replace(/"/g, '#quot;');
  const lines = ['flowchart TD'];
  for (const n of graph.nodes) {
    lines.push(n.gate ? `  ${name(n.id)}(["${text(n.label[lang])}"])` : `  ${name(n.id)}["${text(n.label[lang])}"]`);
  }
  for (const e of graph.edges) {
    lines.push(e.label ? `  ${name(e.from)} -->|"${text(e.label[lang])}"| ${name(e.to)}` : `  ${name(e.from)} --> ${name(e.to)}`);
  }
  return lines.join('\n') + '\n';
}

const GATE_WORDS = {
  en: {
    login: 'You sign in yourself.',
    otp: 'You enter the verification code yourself.',
    'legal-choice': 'You confirm a choice that cannot be changed afterwards.',
    authorize: 'You approve the access yourself.',
  },
  vi: {
    login: 'Bạn tự đăng nhập.',
    otp: 'Bạn tự nhập mã xác minh.',
    'legal-choice': 'Bạn xác nhận một lựa chọn không thể đổi sau khi gửi.',
    authorize: 'Bạn tự cấp quyền truy cập.',
  },
};

/** The graph as plain numbered sentences: what happens, where the person acts, where it branches. */
export function describeGraph(graph, lang = 'en') {
  const index = new Map(graph.nodes.map((n, i) => [n.id, i + 1]));
  const out = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) out.get(e.from).push(e);
  const lines = [graph.title[lang]];
  graph.nodes.forEach((n, i) => {
    const sentences = [`${i + 1}. ${n.label[lang]}.`];
    if (n.gate) sentences.push(GATE_WORDS[lang][n.gate]);
    const edges = out.get(n.id);
    const branching = edges.filter((e) => e.label);
    if (branching.length) {
      const parts = branching.map((e) => `${e.label[lang]} (go to step ${index.get(e.to)})`);
      sentences.push(lang === 'vi' ? `Sau đó: ${parts.join('; ')}.` : `Then: ${parts.join('; ')}.`);
    } else if (edges.length === 1 && edges[0].to !== graph.nodes[i + 1]?.id) {
      sentences.push(lang === 'vi' ? `Tiếp theo là bước ${index.get(edges[0].to)}.` : `Next is step ${index.get(edges[0].to)}.`);
    } else if (edges.length === 0) {
      sentences.push(lang === 'vi' ? 'Kết thúc.' : 'The workflow ends here.');
    }
    lines.push(sentences.join(' '));
  });
  return lines.join('\n') + '\n';
}

/** Compile workflow.yaml text. Never touches the disk except to read step modules from baseDir. */
export function compileWorkflow(yamlText, { baseDir = '.' } = {}) {
  let doc;
  try {
    doc = parseYaml(yamlText);
  } catch (e) {
    if (e instanceof YamlError) return { ok: false, errors: [{ rule: 'yaml', path: '$', message: e.message }] };
    throw e;
  }
  const errors = validateWorkflowSpec(doc);
  if (errors.length) return { ok: false, errors };

  const edges = buildEdges(doc.steps);
  errors.push(...validateGraph(doc.steps, edges));
  if (errors.length) return { ok: false, errors };

  const root = resolve(baseDir);
  const modules = {};
  for (const step of doc.steps) {
    const file = `step-${step.id}.mjs`;
    let source;
    if (step.module) {
      const abs = resolve(root, step.module);
      const rel = relative(root, abs);
      if (rel.startsWith('..') || !existsSync(abs)) {
        errors.push({ rule: 'missing-module', path: `$.steps.${step.id}.module`, message: `Module not found inside the workflow folder: ${step.module}` });
        continue;
      }
      source = readFileSync(abs, 'utf8');
    } else {
      source = generatedModule(step, doc.entry);
    }
    const report = validateZeroStorageSource(source, file);
    for (const v of report.violations) errors.push({ rule: v.rule, path: `$.steps.${step.id}`, message: v.message });
    modules[file] = source;
  }
  if (errors.length) return { ok: false, errors };

  const workflow = {
    name: doc.id,
    title: doc.title.en,
    profile: 'client-zero-storage',
    version: doc.version,
    platform: doc.platform,
    entryUrl: doc.entry,
    pauseGates: [...new Set(doc.steps.filter((s) => s.gate).map((s) => GATE_TO_MANIFEST[s.gate.reason]))],
    outputs: doc.outputs,
    driftFallback: { endpoint: doc.stuckHelp, enabled: true },
    steps: doc.steps.map((s) => manifestStep(s, doc)),
  };
  const graph = buildGraph(doc, edges);
  return { ok: true, errors: [], workflow, graph, modules, mermaid: toMermaid(graph) };
}

export function writeBundle(result, outDir, { mermaid = false } = {}) {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (/^step-.*\.mjs$/.test(f) && !(f in result.modules)) rmSync(join(dir, f));
  for (const [file, source] of Object.entries(result.modules)) writeFileSync(join(dir, file), source);
  writeFileSync(join(dir, 'workflow.json'), JSON.stringify(result.workflow, null, 2) + '\n');
  writeFileSync(join(dir, 'graph.json'), JSON.stringify(result.graph, null, 2) + '\n');
  if (mermaid) writeFileSync(join(dir, 'graph.mmd'), result.mermaid);
  return validateZeroStorageBundle(dir);
}

const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const outIdx = args.indexOf('--out');
  const langIdx = args.indexOf('--lang');
  const lang = langIdx >= 0 ? args[langIdx + 1] : 'en';
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--lang');
  if (!file || (!flag('--check') && !flag('--explain') && outIdx < 0) || (lang !== 'en' && lang !== 'vi')) {
    console.error('usage: node compile-workflow.mjs <workflow.yaml> (--out <dir> [--mermaid] | --check | --explain [--lang en|vi])');
    process.exit(2);
  }
  const result = compileWorkflow(readFileSync(file, 'utf8'), { baseDir: dirname(resolve(file)) });
  if (!result.ok) {
    for (const e of result.errors) console.error(`${e.rule}\t${e.path}\t${e.message}`);
    process.exit(1);
  }
  if (flag('--explain')) {
    process.stdout.write(describeGraph(result.graph, lang));
  } else if (flag('--check')) {
    console.log(JSON.stringify({ ok: true, steps: result.workflow.steps.length }));
  } else {
    const report = writeBundle(result, args[outIdx + 1], { mermaid: flag('--mermaid') });
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }
}
