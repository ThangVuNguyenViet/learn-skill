#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORBIDDEN_OUTPUT_KEY = /^(cookie|cookies|session|session[-_]?token|storage[-_]?state|refresh[-_]?token|access[-_]?token|jwt|csrf|xsrf|bearer)$/i;

const NODE_BUILTIN_SPEC = '(?:node:[a-z0-9_/-]+|(?:fs(?:/promises)?|path|os|child_process|http|https|net|crypto|vm|url|util|stream|buffer|events|worker_threads))';

const CODE_RULES = [
  {
    rule: 'no-node-builtins',
    pattern: new RegExp(
      `(?:from\\s+['"]${NODE_BUILTIN_SPEC}['"]|(?:require|import)\\s*\\(\\s*['"]${NODE_BUILTIN_SPEC}['"]\\s*\\)|\\bprocess\\.(?:env|exit)\\b)`
    ),
    message: 'Node built-in modules and process globals are forbidden in client-zero-storage browser modules',
  },
  {
    rule: 'no-tier0-or-catalog',
    pattern: /\b(?:http-step|run-step|api-anything|playwright)\b|\btier\s*[:=]\s*['"]?0[ab]?['"]?|\brung\s*[:=]\s*['"]?0[ab]?['"]?/,
    message: 'Tier 0 HTTP runners, api-anything, and Playwright CLI references are forbidden in client-zero-storage',
  },
  {
    rule: 'no-session-vault',
    pattern: /\b(?:session-vault|readVault|writeVault|updateVault|storageState)\b|\.learn-skill\/sessions/,
    message: 'Session vault references are forbidden in client-zero-storage',
  },
  {
    rule: 'no-cookie-or-token-exfiltration',
    pattern: /\b(?:document\.cookie|document\s*\[\s*['"]cookie['"]\s*\]|chrome\.cookies|browser\.cookies|cookieStore)\b|\b(?:localStorage|sessionStorage)\s*(?:\.\s*[A-Za-z_$][\w$]*|\[)|(?:window|globalThis|self)\s*\[\s*['"](?:localStorage|sessionStorage)['"]\s*\]|(?:Object\.(?:entries|keys|values)|JSON\.stringify)\s*\(\s*(?:localStorage|sessionStorage)\s*\)/,
    message: 'Reading or exporting cookies or browser storage tokens is forbidden in client-zero-storage',
  },
];

export function validateZeroStorageSource(code, filename = 'step.mjs') {
  const violations = [];
  for (const check of CODE_RULES) {
    if (check.pattern.test(code)) {
      violations.push({ rule: check.rule, file: filename, message: check.message });
    }
  }
  return {
    ok: violations.length === 0,
    file: filename,
    violations,
  };
}

export function validateZeroStorageBundle(bundleDir) {
  const absDir = resolve(bundleDir);
  const violations = [];

  if (!existsSync(absDir)) {
    return { ok: false, bundleDir: absDir, violations: [{ rule: 'missing-bundle', message: `Bundle directory does not exist: ${absDir}` }] };
  }

  const manifestPath = join(absDir, 'workflow.json');
  if (!existsSync(manifestPath)) {
    violations.push({ rule: 'missing-manifest', file: 'workflow.json', message: 'workflow.json manifest is required' });
    return { ok: false, bundleDir: absDir, violations };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    violations.push({ rule: 'invalid-manifest', file: 'workflow.json', message: `Invalid JSON in workflow.json: ${err.message}` });
    return { ok: false, bundleDir: absDir, violations };
  }

  if (manifest.profile !== 'client-zero-storage') {
    violations.push({ rule: 'invalid-profile', file: 'workflow.json', message: `Manifest profile must be "client-zero-storage", got "${manifest.profile}"` });
  }

  for (const outKey of manifest.outputs || []) {
    if (FORBIDDEN_OUTPUT_KEY.test(String(outKey))) {
      violations.push({ rule: 'forbidden-output-key', file: 'workflow.json', message: `Output key "${outKey}" is forbidden in client-zero-storage` });
    }
  }

  if (!Array.isArray(manifest.steps) || manifest.steps.length === 0) {
    violations.push({ rule: 'missing-steps', file: 'workflow.json', message: 'Manifest must declare at least one step' });
  } else {
    for (const step of manifest.steps) {
      const r = String(step.rung ?? step.tier ?? '');
      if (r === '0' || r === '0a' || r === '0b') {
        violations.push({ rule: 'forbidden-rung', file: 'workflow.json', message: `Step "${step.id}" uses forbidden rung "${r}"` });
      }
      if (step.apiAnything || step.sessionVault) {
        violations.push({ rule: 'forbidden-step-capability', file: 'workflow.json', message: `Step "${step.id}" references forbidden apiAnything/sessionVault` });
      }
      if (step.file) {
        const resolvedStep = resolve(absDir, step.file);
        const rel = relative(absDir, resolvedStep);
        if (rel.startsWith('..') || !existsSync(resolvedStep)) {
          violations.push({ rule: 'missing-step-file', file: step.file, message: `Declared step file missing or outside bundle: ${step.file}` });
        }
      }
    }
  }

  const graphPath = join(absDir, 'graph.json');
  if (existsSync(graphPath)) {
    try {
      const graph = JSON.parse(readFileSync(graphPath, 'utf8'));
      for (const node of graph.nodes ?? []) {
        if (typeof node.guideStepId !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(node.guideStepId)) {
          violations.push({ rule: 'missing-guide-step-id', file: 'graph.json', message: `Node "${node.id}" needs a guideStepId (the CareHub setup step id)` });
        }
      }
    } catch (err) {
      violations.push({ rule: 'invalid-graph', file: 'graph.json', message: `Invalid JSON in graph.json: ${err.message}` });
    }
  }

  const entries = readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(mjs|js|ts)$/.test(entry.name)) continue;
    const filePath = join(absDir, entry.name);
    const code = readFileSync(filePath, 'utf8');

    const sourceReport = validateZeroStorageSource(code, entry.name);
    violations.push(...sourceReport.violations);

    if (entry.name.startsWith('step-')) {
      const exportsRun = /export\s+(?:async\s+)?function\s+run\b|export\s*\{[^}]*\brun\b/.test(code);
      if (!exportsRun) {
        violations.push({ rule: 'missing-run-export', file: entry.name, message: `${entry.name} must export function run(ctx)` });
      }
    }
  }

  return {
    ok: violations.length === 0,
    bundleDir: absDir,
    violations,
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
  const bundleDir = process.argv[2];
  if (!bundleDir) {
    console.error('usage: node validate-zero-storage.mjs <bundle-dir>');
    process.exit(2);
  }
  const report = validateZeroStorageBundle(bundleDir);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
