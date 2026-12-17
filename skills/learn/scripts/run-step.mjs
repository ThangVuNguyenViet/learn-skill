#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { validateZeroStorageSource } from './validate-zero-storage.mjs';

function resolveLearnSkillHome(opts = {}) {
  if (opts.learnSkillHome) return opts.learnSkillHome;
  if (process.env.LEARN_SKILL_HOME) return process.env.LEARN_SKILL_HOME;
  const home = opts.homeDir || process.env.HOME || homedir();
  return join(home, '.learn-skill');
}

function stepBaseName(stepFile) {
  return basename(stepFile).replace(/(\.click|\.browser|\.http)?\.(mjs|js|ts)$/, '');
}

function resolveFallbackFile(absStepFile, explicitPath, stepProp, suffixes) {
  const dir = dirname(absStepFile);
  if (explicitPath) return resolve(explicitPath);
  if (stepProp) return resolve(dir, stepProp);
  const base = join(dir, stepBaseName(absStepFile));
  for (const suffix of suffixes) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function buildPlaywrightRunCode(rawSource, inputs = {}, { profile = 'personal' } = {}) {
  const trimmed = rawSource.trim();
  const hasExport = /^\s*export\b/m.test(trimmed);
  if (!hasExport) {
    const expr = trimmed.replace(/;$/, '');
    return `async (page) => await (${expr})(page, ${JSON.stringify(inputs)})`;
  }

  let hasDefaultExport = false;
  let body = trimmed.replace(/^([ \t]*)export\s+default\s+/gm, (_, indent) => {
    hasDefaultExport = true;
    return `${indent}const __defaultExport = `;
  });

  body = body.replace(
    /^([ \t]*)export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm,
    '$1'
  );

  body = body.replace(/^([ \t]*)export\s*\{([^}]*)\}\s*;?/gm, (_, indent, specifiers) => {
    const lines = [];
    for (const part of specifiers.split(',').map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (m) {
        if (m[2] === 'default') {
          hasDefaultExport = true;
          lines.push(`${indent}const __defaultExport = ${m[1]};`);
        } else if (m[2] === 'run') {
          lines.push(`${indent}const __namedRun = ${m[1]};`);
        }
      }
    }
    return lines.join('\n');
  });

  const runSigMatch = trimmed.match(/\b(?:async\s+)?function\s+run\s*\(([^)]*)\)|\bconst\s+run\s*=\s*(?:async\s*)?\(([^)]*)\)/);
  const runParams = (runSigMatch?.[1] ?? runSigMatch?.[2] ?? '').trim();
  const destructuresPage = /^\{\s*page\b/.test(runParams);
  const takesPageParam = /^page\b/.test(runParams) || destructuresPage;
  const usesPageInSource = /\bpage\s*\./.test(trimmed) || /\bctx\.page\b/.test(trimmed);

  const runInPageContext =
    profile === 'client-zero-storage' ||
    (!hasDefaultExport && Boolean(runSigMatch) && !takesPageParam && !usesPageInSource);

  const serializedInputs = JSON.stringify(inputs);
  const resolveTarget = `
  const __target = typeof __defaultExport !== 'undefined'
    ? (typeof __defaultExport === 'function' ? __defaultExport : __defaultExport?.run)
    : (typeof __namedRun === 'function' ? __namedRun : (typeof run === 'function' ? run : undefined));
  if (typeof __target !== 'function') {
    throw new Error('Browser step must export a default function or run(ctx)');
  }`;

  if (runInPageContext) {
    return `async (page) => {
  return await page.evaluate(async (__inputs) => {
${body};
${resolveTarget}
    const __ctxObj = typeof __defaultExport === 'object' && __defaultExport !== null ? __defaultExport : undefined;
    return await __target.call(__ctxObj, __inputs);
  }, ${serializedInputs});
}`;
  }

  const callExpr = destructuresPage
    ? `await __target.call(__ctxObj, { page, inputs: __inputs, ...__inputs })`
    : `await __target.call(__ctxObj, page, __inputs)`;

  return `async (page) => {
  const __inputs = ${serializedInputs};
${body};
${resolveTarget}
  const __ctxObj = typeof __defaultExport === 'object' && __defaultExport !== null ? __defaultExport : undefined;
  return ${callExpr};
}`;
}

export function defaultPlaywrightAdapter({
  workflow,
  stepFile,
  inputs = {},
  runDir,
  profile = 'personal',
  execFileSync: execFn = execFileSync,
}) {
  const rawSource = readFileSync(stepFile, 'utf8');
  const code = buildPlaywrightRunCode(rawSource, inputs, { profile });
  let out;
  try {
    out = execFn(
      'npx',
      ['-y', 'playwright@1.64.1', 'cli', `-s=${workflow}`, 'run-code', code, '--raw'],
      { encoding: 'utf8', cwd: runDir }
    );
  } catch (err) {
    const detail = [err?.stdout, err?.stderr, err?.message]
      .filter(Boolean)
      .map((s) => String(s).trim())
      .find(Boolean) || 'Playwright execution failed';
    return { ok: false, error: detail };
  }
  const text = String(out ?? '');
  if (/^### Error/m.test(text)) {
    return { ok: false, error: text.trim() };
  }
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { ok: true, data };
}

async function loadStepModule(stepFile) {
  const abs = resolve(stepFile);
  const raw = readFileSync(abs, 'utf8');
  if (/^\s*async\s*\(/.test(raw) && !/\bexport\b/.test(raw)) {
    return { tier: 1, legacyBrowserFn: true, file: abs };
  }
  const mod = await import(pathToFileURL(abs).href);
  const def = mod.default ?? mod;
  if (typeof def === 'function') {
    return {
      tier: mod.tier ?? 1,
      ...(mod.rung !== undefined ? { rung: mod.rung } : {}),
      run: def,
      file: abs,
    };
  }
  return {
    ...(mod.tier !== undefined ? { tier: mod.tier } : {}),
    ...(mod.rung !== undefined ? { rung: mod.rung } : {}),
    ...def,
    file: abs,
  };
}

export async function runStep(options) {
  const {
    workflow,
    stepFile,
    inputs = {},
    profile = 'personal',
    homeDir,
    learnSkillHome,
    sessionsDir,
    fallbackFile,
    clickFallbackFile,
    browserAdapter = defaultPlaywrightAdapter,
    execFileSync: execFn,
  } = options;

  if (!workflow || !stepFile) {
    throw new Error('workflow and stepFile are required');
  }
  if (profile !== 'personal' && profile !== 'client-zero-storage') {
    throw new Error(`Invalid profile "${profile}". Expected "personal" or "client-zero-storage".`);
  }

  const absStepFile = resolve(stepFile);
  const rawSource = readFileSync(absStepFile, 'utf8');

  // Zero-storage guarantee: never import http-step.mjs or session-vault.mjs under client-zero-storage.
  if (profile === 'client-zero-storage') {
    const sourceReport = validateZeroStorageSource(rawSource, basename(absStepFile));
    if (!sourceReport.ok) {
      return {
        ok: false,
        status: 'PROFILE_FORBIDDEN',
        code: 'PROFILE_FORBIDDEN',
        message: sourceReport.violations.map((v) => v.message).join('; '),
        violations: sourceReport.violations,
      };
    }
  }

  const learnHome = resolveLearnSkillHome({ homeDir, learnSkillHome });
  const runDir = join(learnHome, 'runs', workflow);
  mkdirSync(runDir, { recursive: true });

  const stepDef = await loadStepModule(absStepFile);
  const isTier0 = ['0', '0a', '0b'].includes(String(stepDef.tier ?? stepDef.rung ?? ''));
  const hasForbiddenRung = ['0', '0a', '0b'].includes(String(stepDef.rung ?? ''));

  if (profile === 'client-zero-storage' && (isTier0 || hasForbiddenRung)) {
    return {
      ok: false,
      status: 'PROFILE_FORBIDDEN',
      code: 'PROFILE_FORBIDDEN',
      message: 'Tier 0 HTTP and session vault access are forbidden under client-zero-storage profile',
    };
  }

  const started = Date.now();
  const name = stepBaseName(absStepFile);
  let result;

  if (isTier0) {
    const { executeHttpStep } = await import('./http-step.mjs');
    try {
      result = await executeHttpStep(stepDef, inputs, {
        profile,
        homeDir,
        learnSkillHome: learnHome,
        sessionsDir,
      });
    } catch (err) {
      result = {
        ok: false,
        tier: 0,
        status: 'HTTP_ERROR',
        code: 'HTTP_ERROR',
        error: err?.message || String(err),
      };
    }

    if (!result.ok && (result.status === 'BOT_BLOCKED' || result.status === 'CHECK_FAILED')) {
      const fallbackReason = result.status === 'CHECK_FAILED' ? 'check_failed' : '403_bot_block';
      const rung1Path = resolveFallbackFile(absStepFile, fallbackFile, stepDef.fallback, ['.browser.mjs', '.browser.js']);
      const rung4Path = resolveFallbackFile(absStepFile, clickFallbackFile, stepDef.clickFallback, ['.click.mjs', '.click.js']);

      if (rung1Path) {
        const r1 = await browserAdapter({
          workflow,
          stepFile: rung1Path,
          inputs,
          runDir,
          tier: 1,
          profile,
          execFileSync: execFn,
        });
        if (r1?.ok) {
          result = {
            ok: true,
            tier: 1,
            fallback: true,
            fallbackFrom: 0,
            reason: fallbackReason,
            data: r1.data,
          };
        } else if (rung4Path) {
          const r4 = await browserAdapter({
            workflow,
            stepFile: rung4Path,
            inputs,
            runDir,
            tier: 4,
            profile,
            execFileSync: execFn,
          });
          if (r4?.ok) {
            result = {
              ok: true,
              tier: 4,
              fallback: true,
              fallbackFrom: 1,
              reason: fallbackReason,
              data: r4.data,
            };
          } else {
            result = {
              ok: false,
              tier: 4,
              fallback: true,
              fallbackFrom: 1,
              status: 'FALLBACK_FAILED',
              error: r4?.error || r1?.error || 'Browser fallback failed',
            };
          }
        } else {
          result = {
            ok: false,
            tier: 1,
            fallback: true,
            fallbackFrom: 0,
            status: 'FALLBACK_FAILED',
            error: r1?.error || 'Rung 1 fallback failed',
          };
        }
      } else if (rung4Path) {
        const r4 = await browserAdapter({
          workflow,
          stepFile: rung4Path,
          inputs,
          runDir,
          tier: 4,
          profile,
          execFileSync: execFn,
        });
        result = r4?.ok
          ? { ok: true, tier: 4, fallback: true, fallbackFrom: 0, reason: fallbackReason, data: r4.data }
          : { ok: false, tier: 4, fallback: true, fallbackFrom: 0, status: 'FALLBACK_FAILED', error: r4?.error || 'Rung 4 fallback failed' };
      }
    }
  } else if (Number(stepDef.tier ?? stepDef.rung) === 2 && typeof stepDef.run === 'function') {
    try {
      const data = await stepDef.run(inputs);
      result = { ok: true, tier: 2, data };
    } catch (err) {
      result = {
        ok: false,
        tier: 2,
        status: 'STEP_FAILED',
        code: 'STEP_FAILED',
        error: err?.message || String(err),
      };
    }
  } else {
    try {
      const adapterRes = await browserAdapter({
        workflow,
        stepFile: absStepFile,
        stepDef,
        inputs,
        runDir,
        tier: stepDef.tier ?? 1,
        profile,
        execFileSync: execFn,
      });
      result = {
        ok: Boolean(adapterRes?.ok),
        tier: stepDef.tier ?? 1,
        data: adapterRes?.data,
        error: adapterRes?.error,
      };
    } catch (err) {
      result = {
        ok: false,
        tier: stepDef.tier ?? 1,
        status: 'STEP_FAILED',
        code: 'STEP_FAILED',
        error: err?.message || String(err),
      };
    }
  }

  const serialized = result.ok
    ? (typeof result.data === 'string' ? result.data : JSON.stringify(result.data ?? null))
    : JSON.stringify(result);

  appendFileSync(
    join(runDir, 'steps.log'),
    JSON.stringify({
      at: new Date(started).toISOString(),
      step: name,
      tier: result.tier ?? (isTier0 ? 0 : 1),
      fallback: Boolean(result.fallback) || absStepFile.endsWith('.click.js') || absStepFile.endsWith('.click.mjs'),
      ...(result.fallbackFrom !== undefined ? { fallbackFrom: result.fallbackFrom } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
      ok: result.ok,
      ...(result.status ? { status: result.status } : {}),
      ms: Date.now() - started,
      output: createHash('sha256').update(serialized || '').digest('hex').slice(0, 12),
    }) + '\n'
  );

  const saved = join(runDir, 'out', `${name}.json`);
  if (result.ok) {
    mkdirSync(join(runDir, 'out'), { recursive: true });
    writeFileSync(saved, serialized);
  }

  return { ...result, savedPath: result.ok ? saved : undefined };
}

const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const { values, positionals } = parseArgs({
    options: {
      profile: { type: 'string', default: 'personal' },
      fallback: { type: 'string' },
      'click-fallback': { type: 'string' },
      'browser-adapter': { type: 'string' },
      account: { type: 'string' },
    },
    allowPositionals: true,
  });
  if (values.account) process.env.LEARN_SKILL_ACCOUNT = values.account;
  const [workflow, stepFile, inputsJson = '{}'] = positionals;
  if (!workflow || !stepFile) {
    console.error('usage: node run-step.mjs <workflow> <step.mjs> [inputs-json] [--profile=personal|client-zero-storage]');
    process.exit(2);
  }
  if (values.profile !== 'personal' && values.profile !== 'client-zero-storage') {
    process.stdout.write(JSON.stringify({
      ok: false,
      status: 'INVALID_PROFILE',
      code: 'INVALID_PROFILE',
      message: `Invalid profile "${values.profile}". Expected "personal" or "client-zero-storage".`,
    }) + '\n');
    process.exit(2);
  }
  let browserAdapter;
  if (values['browser-adapter']) {
    const adapterMod = await import(pathToFileURL(resolve(values['browser-adapter'])).href);
    browserAdapter = adapterMod.default ?? adapterMod.runBrowserStep;
  }
  const inputs = JSON.parse(inputsJson);
  const res = await runStep({
    workflow,
    stepFile,
    inputs,
    profile: values.profile,
    fallbackFile: values.fallback,
    clickFallbackFile: values['click-fallback'],
    browserAdapter,
  });
  if (!res.ok) {
    process.stdout.write(JSON.stringify(res) + '\n');
    process.exit(res.status === 'PROFILE_FORBIDDEN' ? 2 : 1);
  }
  const out = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? null);
  if (out.length <= 4000) process.stdout.write(`Saved to ${res.savedPath}\n${out}\n`);
  else process.stdout.write(`Saved ${out.length} characters to ${res.savedPath}\nStarts with: ${out.slice(0, 300)}\n`);
  process.exit(0);
}
