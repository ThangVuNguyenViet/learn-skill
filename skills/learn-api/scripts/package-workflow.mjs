#!/usr/bin/env node
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function resolveHome(opts = {}) {
  return opts.homeDir || process.env.HOME || homedir();
}

function normalizeWorkflowSlug(name) {
  const clean = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/^do-/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) throw new Error('Workflow name is required');
  return clean;
}

function ensureSymlink(target, linkPath) {
  mkdirSync(dirname(linkPath), { recursive: true });
  try {
    const st = lstatSync(linkPath);
    if (st.isSymbolicLink()) {
      unlinkSync(linkPath);
    } else {
      rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // linkPath does not exist yet
  }
  symlinkSync(target, linkPath, 'dir');
}

function rungLabel(rung) {
  const r = String(rung ?? '1');
  if (r === '3') return 'AI check';
  if (r === '4') return 'clicks in Chrome';
  return 'instant';
}

function buildMermaidGraph(steps = []) {
  const lines = ['```mermaid', 'flowchart TD'];
  steps.forEach((step, idx) => {
    const nodeId = `S${idx + 1}`;
    const label = `${step.title || step.id} (${rungLabel(step.rung)}${step.mutates ? ' · asks first' : ''})`;
    lines.push(`  ${nodeId}["${label.replace(/"/g, "'")}"]`);
    if (idx > 0) {
      lines.push(`  S${idx} --> ${nodeId}`);
    }
  });
  lines.push('```');
  return lines.join('\n');
}

function buildParallelProseMd(spec, skillName) {
  if (typeof spec.prose === 'string' && spec.prose.trim()) {
    return spec.prose;
  }
  const params = spec.parameters || [];
  const returns = spec.returns || [];
  const steps = spec.steps || [];
  const paramLines = params.length
    ? params.map((p) => `- \`${p.name}\`: ${p.description || ''}`).join('\n')
    : '- None';
  const returnLines = returns.length
    ? returns.map((r) => `- \`${r.name}\`: ${r.description || ''}`).join('\n')
    : '- Final step output';
  const branchLines = steps.map((step) => {
    const r = String(step.rung ?? '1');
    if (r === '0a') {
      return `  call ${step.id} # npx -y api-anything@0.7.0 call ${step.site} ${step.op}`;
    }
    if (r === '3') {
      return `  call ${step.id} # inline judgment`;
    }
    return `  call ${step.id} # node ~/.agents/skills/learn-api/scripts/run-step.mjs ${skillName} ~/.agents/skills/${skillName}/scripts/step-${step.id}.mjs`;
  }).join('\n');

  return `---
name: ${skillName}
kind: function
---

# ${spec.title || skillName}

### Parameters

${paramLines}

### Returns

${returnLines}

### Execution

\`\`\`prose
parallel:
${branchLines}
\`\`\`
`;
}

function buildSkillMd(spec, skillName) {
  const params = spec.parameters || [];
  const returns = spec.returns || [];
  const steps = spec.steps || [];

  const paramLines = params.length
    ? params.map((p) => `- \`${p.name}\`${p.required ? ' (required)' : ''}: ${p.description || ''}`).join('\n')
    : '- None';

  const returnLines = returns.length
    ? returns.map((r) => `- \`${r.name}\`: ${r.description || ''}`).join('\n')
    : '- Final step output';

  const hasDirectBrowserSteps = steps.some((s) => ['1', '4'].includes(String(s.rung ?? '1')));
  const hasBrowserFallbacks = steps.some((s) => Boolean(s.fallbackCode || s.clickFallbackCode));
  const hasTier0Steps = steps.some((s) => ['0', '0b'].includes(String(s.rung ?? '')));
  const originArg = spec.origin ? ` ${spec.origin}` : '';
  const originPlaceholder = spec.origin || '<origin>';

  const stepSections = steps.map((step, idx) => {
    const num = idx + 1;
    const lines = [`### ${num}. ${step.title || step.id}`];
    if (step.mutates || step.approvalAction) {
      lines.push(`- **Approval gate:** Ask the person to confirm before running this step (${step.approvalAction || 'save/send/pay/delete'}), showing what will be sent.`);
    }
    const r = String(step.rung ?? '1');
    if (r === '0a') {
      lines.push(`- Run \`npx -y api-anything@0.7.0 call ${step.site} ${step.op}${step.argsTemplate ? ' ' + step.argsTemplate : ''}\`.`);
    } else if (r === '3') {
      lines.push(`- Inline judgment: ${step.prompt || step.description || 'Evaluate the previous step output.'}`);
    } else {
      const scriptRel = `scripts/step-${step.id}.mjs`;
      lines.push(`- Run \`node ~/.agents/skills/learn-api/scripts/run-step.mjs ${skillName} ~/.agents/skills/${skillName}/${scriptRel} '<inputs-json>'\`.`);
      if (step.fallbackCode) {
        lines.push(`- Automatic Rung 1 fallback: \`scripts/step-${step.id}.browser.mjs\`.`);
      }
      if (step.clickFallbackCode) {
        lines.push(`- Click fallback: \`scripts/step-${step.id}.click.mjs\`.`);
      }
    }
    return lines.join('\n');
  }).join('\n\n');

  const parallelNote = spec.hasParallel
    ? `\nThis workflow uses parallel branches; run \`${skillName}.prose.md\` with OpenProse when executing parallel blocks.\n`
    : '';

  let browserSection = '';
  if (hasDirectBrowserSteps) {
    browserSection = `\n## Browser session\n\n- Start before browser steps: \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} start${originArg}\`\n- Stop when finished: \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} stop\`\n`;
  } else if (hasBrowserFallbacks) {
    browserSection = `\n## Browser fallback\n\n- Tier 0 steps run without Chrome. If a step falls back to Rung 1/4 and needs an open browser session, run \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} start${originArg}\`, re-run the step, and run \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} stop\` when finished.\n`;
  }

  const authRecoveryLine = hasTier0Steps
    ? `\n- If a step exits with \`AUTH_REQUIRED\`: run \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} start ${originPlaceholder}\`, ask the person to sign in inside Chrome, run \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} save-session ${originPlaceholder}\`, run \`node ~/.agents/skills/learn-api/scripts/browser.mjs ${skillName} stop\`, and retry the step.`
    : '';

  return `---
name: ${skillName}
description: ${JSON.stringify(spec.description || `Runs the ${spec.title || skillName} workflow.`)}
---

# ${spec.title || skillName}

Run these steps in order in this conversation. Ask the person for any missing required input before starting.
${parallelNote}
## Parameters

${paramLines}

## Returns

${returnLines}

## Flow

${buildMermaidGraph(steps)}
${browserSection}
## Steps

${stepSections}

## Run state & retro

- Run outputs and logs live under \`~/.learn-skill/runs/${skillName}/\` (\`out/\` and \`steps.log\`).${authRecoveryLine}
- After the run finishes, follow \`~/.agents/skills/learn-api/references/retro.md\` § After a run.
`;
}

export async function packageWorkflow(spec, opts = {}) {
  const slug = normalizeWorkflowSlug(spec.name);
  const skillName = `do-${slug}`;
  const homeDir = resolveHome(opts);

  const canonicalDir = opts.outDir
    ? resolve(opts.outDir)
    : join(homeDir, '.agents', 'skills', skillName);
  const claudeLink = join(homeDir, '.claude', 'skills', skillName);
  const piLink = join(homeDir, '.pi', 'agent', 'skills', skillName);
  if (!opts.replace) {
    const taken = [canonicalDir, ...(opts.skipSymlinks ? [] : [claudeLink, piLink])].find((p) => existsSync(p));
    if (taken) {
      const err = new Error(`${skillName} already exists at ${taken}. Ask the person, then pass --replace or pick another name.`);
      err.code = 'NAME_TAKEN';
      throw err;
    }
  }
  const scriptsDir = join(canonicalDir, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });

  const writtenFiles = [];
  for (const step of spec.steps || []) {
    if (step.code) {
      const stepPath = join(scriptsDir, `step-${step.id}.mjs`);
      writeFileSync(stepPath, step.code);
      writtenFiles.push(stepPath);
    }
    if (step.fallbackCode) {
      const fbPath = join(scriptsDir, `step-${step.id}.browser.mjs`);
      writeFileSync(fbPath, step.fallbackCode);
      writtenFiles.push(fbPath);
    }
    if (step.clickFallbackCode) {
      const clickPath = join(scriptsDir, `step-${step.id}.click.mjs`);
      writeFileSync(clickPath, step.clickFallbackCode);
      writtenFiles.push(clickPath);
    }
  }

  const skillMdPath = join(canonicalDir, 'SKILL.md');
  writeFileSync(skillMdPath, buildSkillMd(spec, skillName));
  writtenFiles.push(skillMdPath);

  if (spec.hasParallel) {
    const prosePath = join(canonicalDir, `${skillName}.prose.md`);
    writeFileSync(prosePath, buildParallelProseMd(spec, skillName));
    writtenFiles.push(prosePath);
  }

  const symlinks = [];
  if (!opts.skipSymlinks) {
    ensureSymlink(canonicalDir, claudeLink);
    ensureSymlink(canonicalDir, piLink);
    symlinks.push(claudeLink, piLink);
  }

  return {
    ok: true,
    skillName,
    canonicalDir,
    symlinks,
    runDir: join(homeDir, '.learn-skill', 'runs', skillName),
    files: writtenFiles,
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
  const { values } = parseArgs({
    options: {
      spec: { type: 'string' },
      'out-dir': { type: 'string' },
      replace: { type: 'boolean', default: false },
    },
  });

  if (!values.spec) {
    console.error('usage: node package-workflow.mjs --spec <spec.json> [--out-dir <dir>] [--replace]');
    process.exit(2);
  }

  const rawSpec = values.spec === '-'
    ? readFileSync(0, 'utf8')
    : readFileSync(resolve(values.spec), 'utf8');
  const spec = JSON.parse(rawSpec);
  try {
    const result = await packageWorkflow(spec, {
      outDir: values['out-dir'],
      replace: values.replace,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, ...(err.code ? { code: err.code } : {}), error: err.message }));
    process.exit(1);
  }
}
