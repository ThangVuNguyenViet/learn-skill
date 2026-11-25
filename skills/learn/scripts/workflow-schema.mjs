// Schema and graph checks for workflow.yaml (client-zero-storage source of truth).
import { FORBIDDEN_OUTPUT_KEY } from './validate-zero-storage.mjs';

export const KINDS = ['navigate', 'fill', 'click', 'read', 'pause'];
export const GATE_REASONS = ['login', 'otp', 'legal-choice', 'authorize'];
// The runner's manifest calls the legal-choice gate "legal".
export const GATE_TO_MANIFEST = { login: 'login', otp: 'otp', 'legal-choice': 'legal', authorize: 'authorize' };
export const OFFICIAL_OUTPUTS = ['appId', 'appSecret', 'secret', 'serviceId', 'oauthCode'];
export const MODULE_KINDS = ['fill', 'click', 'read'];

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const INPUT_NAME = /^[a-z][a-zA-Z0-9-]*$/;
const OUTPUT_NAME = /^[a-z][a-zA-Z0-9]*$/;
const FORBIDDEN_FIELD = /^(cookies?|set[-_]?cookie|session([-_]?(token|id|storage|cookie))?|storage[-_]?state|local[-_]?storage|session[-_]?storage|(access|refresh|auth|id|csrf|xsrf|api)[-_]?token|token|jwt|bearer|password|passwd|credentials?|authorization|vault)$/i;

const TOP_KEYS = ['id', 'title', 'version', 'platform', 'entry', 'stuckHelp', 'outputs', 'steps'];
const STEP_KEYS = ['id', 'guide', 'title', 'kind', 'url', 'gate', 'irreversible', 'inputs', 'outputs', 'expects', 'module', 'rung', 'stuckHelp', 'next', 'branches'];
const GATE_KEYS = ['reason', 'prompt'];
const EXPECTS_KEYS = ['host', 'selectors'];
const BRANCH_KEYS = ['when', 'to'];

// Wording a person should never read in a step label.
const CODE_LABEL = [
  [/`/, 'a backtick'],
  [/=>|&&|\|\|/, 'an operator'],
  [/\bfunction\b|\bconst\b|\basync\b|\bawait\b|\bnull\b|\bundefined\b/, 'a code keyword'],
  [/\b[\w-]+\.(?:mjs|cjs|js|ts|json|ya?ml|html|css)\b/i, 'a file name'],
  [/\bstep-[a-z0-9-]+/, 'an internal step file'],
  [/\b(?:document|window|globalThis|console)\./, 'a browser object'],
  [/querySelector|getElementBy|addEventListener|\bfetch\s*\(/, 'a DOM call'],
  [/\b\w+\s*\(\s*\)/, 'a function call'],
  [/<\/?[a-z][^>]*>/i, 'markup'],
  [/\{\{|\}\}|\$\{/, 'a template placeholder'],
  [/\b(?:data|aria)-[a-z]+/i, 'a page attribute'],
  [/\[(?:data-|role|name|type|aria-)[^\]]*\]/i, 'a selector'],
  [/https?:\/\//i, 'a URL'],
  [/(^|\s)[.#][a-z][\w-]*\s*(?:[{>]|$)/i, 'a CSS selector'],
  [/\b[a-z]+_[a-z0-9_]+\b/, 'a snake_case identifier'],
  [/\b[a-z]+[A-Z][a-zA-Z]+\b/, 'a camelCase identifier'],
];

const SECRET_TEXT = [
  [/\b(?:sk|pk|rk|ghp|gho|ghs|xox[abprs])[-_][A-Za-z0-9_-]{10,}/, 'an API key'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\./, 'a JWT'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i, 'a bearer token'],
  [/\b(?:password|passwd|secret|token|api[-_ ]?key|cookie|session)\s*[:=]\s*["']?(?=[A-Za-z0-9_\-+/]*\d)[A-Za-z0-9_\-+/]{8,}/i, 'a credential assignment'],
  [/\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9])/, 'a long token-like string'],
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

export function codeLabelProblem(text) {
  for (const [re, what] of CODE_LABEL) if (re.test(text)) return what;
  return null;
}

export function secretTextProblem(text) {
  for (const [re, what] of SECRET_TEXT) if (re.test(text)) return what;
  return null;
}

function walkKeys(value, path, out) {
  if (Array.isArray(value)) value.forEach((v, i) => walkKeys(v, `${path}[${i}]`, out));
  else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_FIELD.test(k)) out.push({ rule: 'forbidden-field', path: `${path}.${k}`, message: `Field "${k}" is not allowed: workflows never capture cookies, sessions, tokens or passwords` });
      walkKeys(v, `${path}.${k}`, out);
    }
  }
}

export function validateWorkflowSpec(doc) {
  const errors = [];
  const err = (rule, path, message) => errors.push({ rule, path, message });

  if (!isObj(doc)) {
    err('schema', '$', 'workflow.yaml must be a map');
    return errors;
  }
  walkKeys(doc, '$', errors);
  const forbidden = new Set(errors.map((e) => e.path));

  const unknown = (obj, allowed, path) => {
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k) && !forbidden.has(`${path}.${k}`)) err('unknown-field', `${path}.${k}`, `Unknown field "${k}"`);
    }
  };
  const i18n = (v, path, textChecks = true) => {
    if (!isObj(v)) return err('schema', path, 'Expected { vi, en } text'), false;
    unknown(v, ['vi', 'en'], path);
    let ok = true;
    for (const lang of ['vi', 'en']) {
      if (!nonEmpty(v[lang])) ok = (err('schema', `${path}.${lang}`, `Missing ${lang} text`), false);
      else if (textChecks) {
        const secret = secretTextProblem(v[lang]);
        if (secret) err('secret-in-label', `${path}.${lang}`, `Text contains ${secret}`);
        const code = codeLabelProblem(v[lang]);
        if (code) err('code-in-label', `${path}.${lang}`, `Text shows ${code}; people read this, so write it in plain words`);
      }
    }
    return ok;
  };

  unknown(doc, TOP_KEYS, '$');
  if (!ID.test(String(doc.id ?? ''))) err('schema', '$.id', 'id must be lowercase words joined by hyphens');
  i18n(doc.title, '$.title');
  if (!nonEmpty(doc.version)) err('schema', '$.version', 'version is required');
  if (!ID.test(String(doc.platform ?? ''))) err('schema', '$.platform', 'platform must be lowercase words joined by hyphens');
  if (!/^https:\/\/[^\s/]+(?:\/\S*)?$/.test(String(doc.entry ?? ''))) err('schema', '$.entry', 'entry must be an https URL');
  if (!nonEmpty(doc.stuckHelp) || /^https?:/.test(doc.stuckHelp)) err('schema', '$.stuckHelp', 'stuckHelp must be the stuck-help endpoint path');

  if (!Array.isArray(doc.outputs) || doc.outputs.length === 0) err('schema', '$.outputs', 'outputs must list the official keys the workflow returns');
  else {
    for (const o of doc.outputs) {
      if (FORBIDDEN_OUTPUT_KEY.test(String(o))) err('forbidden-output', '$.outputs', `Output "${o}" is forbidden: only official app keys leave the workflow`);
      else if (!OFFICIAL_OUTPUTS.includes(o)) err('forbidden-output', '$.outputs', `Output "${o}" is not an official key (allowed: ${OFFICIAL_OUTPUTS.join(', ')})`);
    }
  }

  if (!Array.isArray(doc.steps) || doc.steps.length === 0) {
    err('schema', '$.steps', 'steps must list at least one step');
    return errors;
  }

  const ids = new Set();
  doc.steps.forEach((step, i) => {
    const p = `$.steps[${i}]`;
    if (!isObj(step)) return err('schema', p, 'Each step must be a map');
    unknown(step, STEP_KEYS, p);
    if (!ID.test(String(step.id ?? ''))) err('schema', `${p}.id`, 'step id must be lowercase words joined by hyphens');
    else if (ids.has(step.id)) err('duplicate-id', `${p}.id`, `Duplicate step id "${step.id}"`);
    else ids.add(step.id);
    if (!ID.test(String(step.guide ?? ''))) err('schema', `${p}.guide`, 'guide is required: the CareHub setup step id, lowercase words joined by hyphens');
    i18n(step.title, `${p}.title`);
    if (!KINDS.includes(step.kind)) err('schema', `${p}.kind`, `kind must be one of ${KINDS.join(', ')}`);
    if (step.url != null && !/^https:\/\/[^\s/]+(?:\/\S*)?$/.test(String(step.url))) err('schema', `${p}.url`, 'url must be an https URL');
    if (step.irreversible != null && typeof step.irreversible !== 'boolean') err('schema', `${p}.irreversible`, 'irreversible must be true or false');
    if (step.rung != null && step.rung !== 1 && step.rung !== 4) err('schema', `${p}.rung`, 'rung must be 1 or 4 in client-zero-storage');
    if (step.stuckHelp != null && step.stuckHelp !== false) err('schema', `${p}.stuckHelp`, 'stuckHelp may only be false (turn the fallback off for this step)');

    if (step.gate != null) {
      if (!isObj(step.gate)) err('schema', `${p}.gate`, 'gate must be a map with reason and prompt');
      else {
        unknown(step.gate, GATE_KEYS, `${p}.gate`);
        if (!GATE_REASONS.includes(step.gate.reason)) err('schema', `${p}.gate.reason`, `gate reason must be one of ${GATE_REASONS.join(', ')}`);
        i18n(step.gate.prompt, `${p}.gate.prompt`);
      }
    }
    if (step.kind === 'pause' && step.gate == null) err('schema', `${p}.gate`, 'a pause step needs a gate');

    for (const field of ['inputs', 'outputs']) {
      const list = step[field];
      if (list == null) continue;
      if (!Array.isArray(list)) { err('schema', `${p}.${field}`, `${field} must be a list`); continue; }
      for (const name of list) {
        const rx = field === 'inputs' ? INPUT_NAME : OUTPUT_NAME;
        if (typeof name !== 'string' || !rx.test(name)) err('schema', `${p}.${field}`, `Invalid ${field} name "${name}"`);
        else if (FORBIDDEN_OUTPUT_KEY.test(name) || FORBIDDEN_FIELD.test(name)) err('forbidden-output', `${p}.${field}`, `"${name}" is forbidden: workflows never carry cookies, sessions or tokens`);
        else if (field === 'outputs' && OFFICIAL_OUTPUTS.includes(name) && step.kind !== 'read') err('forbidden-output', `${p}.outputs`, `Only a read step may return "${name}"`);
      }
    }

    if (step.expects != null) {
      if (!isObj(step.expects)) err('schema', `${p}.expects`, 'expects must be a map');
      else {
        unknown(step.expects, EXPECTS_KEYS, `${p}.expects`);
        if (step.expects.host != null && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(step.expects.host))) err('schema', `${p}.expects.host`, 'host must be a domain such as example.com');
        if (step.expects.selectors != null && (!Array.isArray(step.expects.selectors) || step.expects.selectors.some((s) => !nonEmpty(s) || /[\x60\n\r]/.test(s)))) err('schema', `${p}.expects.selectors`, 'selectors must be a list of plain selector strings');
      }
    }
    if (step.module != null && (!nonEmpty(step.module) || !/\.mjs$/.test(step.module) || step.module.startsWith('/') || step.module.split('/').includes('..'))) {
      err('schema', `${p}.module`, 'module must be a relative .mjs path inside the workflow folder');
    }
    if (MODULE_KINDS.includes(step.kind) && step.module == null) err('missing-module', `${p}.module`, `A ${step.kind} step needs a module with its page code`);

    if (step.next !== undefined && step.branches !== undefined) err('schema', p, 'Use next or branches, not both');
    if (step.branches != null) {
      if (!Array.isArray(step.branches) || step.branches.length === 0) err('schema', `${p}.branches`, 'branches must be a non-empty list');
      else step.branches.forEach((b, j) => {
        const bp = `${p}.branches[${j}]`;
        if (!isObj(b)) return err('schema', bp, 'Each branch needs when and to');
        unknown(b, BRANCH_KEYS, bp);
        i18n(b.when, `${bp}.when`);
        if (!ID.test(String(b.to ?? ''))) err('schema', `${bp}.to`, 'to must name a step id');
      });
    }
    if (step.next != null && !ID.test(String(step.next))) err('schema', `${p}.next`, 'next must name a step id (or be empty to end the workflow)');
  });

  return errors;
}

/** Edges of the workflow: explicit next, branches, else the following step. */
export function buildEdges(steps) {
  const edges = [];
  steps.forEach((step, i) => {
    if (step.branches) {
      for (const b of step.branches) edges.push({ from: step.id, to: b.to, label: { vi: b.when.vi, en: b.when.en } });
    } else if (Object.prototype.hasOwnProperty.call(step, 'next')) {
      if (step.next != null) edges.push({ from: step.id, to: step.next });
    } else if (i < steps.length - 1) {
      edges.push({ from: step.id, to: steps[i + 1].id });
    }
  });
  return edges;
}

export function validateGraph(steps, edges) {
  const errors = [];
  const err = (rule, path, message) => errors.push({ rule, path, message });
  const ids = new Set(steps.map((s) => s.id));
  for (const e of edges) {
    if (!ids.has(e.to)) err('dangling-edge', `$.steps.${e.from}`, `Step "${e.from}" points to unknown step "${e.to}"`);
  }
  const out = new Map(steps.map((s) => [s.id, []]));
  for (const e of edges) if (ids.has(e.to)) out.get(e.from).push(e.to);

  const seen = new Set([steps[0].id]);
  const queue = [steps[0].id];
  while (queue.length) for (const n of out.get(queue.shift())) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  for (const s of steps) if (!seen.has(s.id)) err('unreachable-step', `$.steps.${s.id}`, `Step "${s.id}" can never be reached from the first step`);

  // An irreversible step must ask first: it carries a gate itself, or every route to it passes a gated step.
  const byId = new Map(steps.map((s) => [s.id, s]));
  const free = new Set([steps[0].id]);
  const q2 = [steps[0].id];
  while (q2.length) {
    const n = q2.shift();
    if (byId.get(n).gate) continue;
    for (const m of out.get(n)) if (!free.has(m)) { free.add(m); q2.push(m); }
  }
  for (const s of steps) {
    if (s.irreversible === true && !s.gate && free.has(s.id)) {
      err('missing-gate', `$.steps.${s.id}`, `Step "${s.id}" cannot be undone but no pause gate asks the person first`);
    }
  }
  return errors;
}
