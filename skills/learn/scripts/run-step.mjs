#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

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

function defaultPlaywrightAdapter({ workflow, stepFile, inputs, runDir }) {
  const step = readFileSync(stepFile, 'utf8').trim().replace(/;$/, '');
  const code = `async (page) => await (${step})(page, ${JSON.stringify(inputs)})`;
  const out = execFileSync(
    'npx',
    ['-y', 'playwright@1.64.1', 'cli', `-s=${workflow}`, 'run-code', code, '--raw'],
    { encoding: 'utf8', cwd: runDir }
  );
  if (/^### Error/m.test(out)) {
    return { ok: false, error: out };
  }
  let data = out;
  try {
    data = JSON.parse(out);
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
    return { tier: mod.tier ?? 1, run: def, file: abs };
  }
  return { ...def, file: abs };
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
  } = options;

  if (!workflow || !stepFile) {
    throw new Error('workflow and stepFile are required');
  }

  const absStepFile = resolve(stepFile);
  const rawSource = readFileSync(absStepFile, 'utf8');

  // Zero-storage guarantee: never import http-step.mjs or session-vault.mjs under client-zero-storage.
  if (profile === 'client-zero-storage') {
    const forbiddenPattern = /\b(http-step|session-vault|readVault|writeVault|api-anything|document\.cookie|chrome\.cookies|cookieStore|node:fs|tier\s*[:=]\s*0|rung\s*[:=]\s*['"]?0[ab]?['"]?)\b/;
    if (forbiddenPattern.test(rawSource)) {
      return {
        ok: false,
        status: 'PROFILE_FORBIDDEN',
        code: 'PROFILE_FORBIDDEN',
        message: 'Tier 0 HTTP, session vault, and cookie/token export are forbidden under client-zero-storage profile',
      };
    }
  }

  const learnHome = resolveLearnSkillHome({ homeDir, learnSkillHome });
  const runDir = join(learnHome, 'runs', workflow);
  mkdirSync(runDir, { recursive: true });

  const stepDef = await loadStepModule(absStepFile);
  const isTier0 = stepDef.tier === 0 || stepDef.rung === '0b';

  if (profile === 'client-zero-storage' && isTier0) {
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
    result = await executeHttpStep(stepDef, inputs, {
      profile,
      homeDir,
      learnSkillHome: learnHome,
      sessionsDir,
    });

    if (!result.ok && result.status === 'BOT_BLOCKED') {
      const rung1Path = resolveFallbackFile(absStepFile, fallbackFile, stepDef.fallback, ['.browser.mjs', '.browser.js']);
      const rung4Path = resolveFallbackFile(absStepFile, clickFallbackFile, stepDef.clickFallback, ['.click.mjs', '.click.js']);

      if (rung1Path) {
        const r1 = await browserAdapter({
          workflow,
          stepFile: rung1Path,
          inputs,
          runDir,
          tier: 1,
        });
        if (r1?.ok) {
          result = {
            ok: true,
            tier: 1,
            fallback: true,
            fallbackFrom: 0,
            reason: '403_bot_block',
            data: r1.data,
          };
        } else if (rung4Path) {
          const r4 = await browserAdapter({
            workflow,
            stepFile: rung4Path,
            inputs,
            runDir,
            tier: 4,
          });
          if (r4?.ok) {
            result = {
              ok: true,
              tier: 4,
              fallback: true,
              fallbackFrom: 1,
              reason: '403_bot_block',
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
        });
        result = r4?.ok
          ? { ok: true, tier: 4, fallback: true, fallbackFrom: 0, reason: '403_bot_block', data: r4.data }
          : { ok: false, tier: 4, fallback: true, fallbackFrom: 0, status: 'FALLBACK_FAILED', error: r4?.error || 'Rung 4 fallback failed' };
      }
    }
  } else if (stepDef.tier === 2 && typeof stepDef.run === 'function') {
    const data = await stepDef.run(inputs);
    result = { ok: true, tier: 2, data };
  } else {
    const adapterRes = await browserAdapter({
      workflow,
      stepFile: absStepFile,
      stepDef,
      inputs,
      runDir,
      tier: stepDef.tier ?? 1,
    });
    result = {
      ok: Boolean(adapterRes?.ok),
      tier: stepDef.tier ?? 1,
      data: adapterRes?.data,
      error: adapterRes?.error,
    };
  }

  const serialized = result.ok
    ? (typeof result.data === 'string' ? result.data : JSON.stringify(result.data))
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
    },
    allowPositionals: true,
  });
  const [workflow, stepFile, inputsJson = '{}'] = positionals;
  if (!workflow || !stepFile) {
    console.error('usage: node run-step.mjs <workflow> <step.mjs> [inputs-json] [--profile=personal|client-zero-storage]');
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
  const out = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  if (out.length <= 4000) process.stdout.write(`Saved to ${res.savedPath}\n${out}\n`);
  else process.stdout.write(`Saved ${out.length} characters to ${res.savedPath}\nStarts with: ${out.slice(0, 300)}\n`);
  process.exit(0);
}
