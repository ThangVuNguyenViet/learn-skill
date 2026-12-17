# Compiling steps

For each recorded step, match the requests it caused using `diff-samples.mjs` (across two sample runs) and `trace-summary.mjs`, then move it to the cheapest rung allowed by the active profile that passes the step's check.

## The ladder (`personal` profile)

| Rung | When it fits | What you write |
|---|---|---|
| 0a. Catalog delegation | Public read matched in `api-anything` at intake or compile time. | `npx -y api-anything@0.7.0 call <site> <op> ...` |
| 0b. Tier 0 bare HTTP | Authenticated or custom HTTP step whose inputs, headers, and CSRF source are known. | `scripts/step-<id>.mjs` exporting `{ tier: 0, origin, auth?, csrf?, dynamicHeaders?, refreshRecipe?, request(inputs), parse?, check? }` |
| 1. In-page request | Tier 0 hits TLS/bot checks (`403`), or the request relies on live page state. | `scripts/step-<id>.browser.mjs` exporting `default async (page, inputs) => ...` |
| 2. Plain code | Deterministic decision or transform: filter, compare, format, total. | `scripts/step-<id>.mjs` exporting `tier = 2` and `async function run(inputs)` |
| 3. Judgment | Classify, summarise, or extract from free text with no deterministic rule. | Inline prompt instructions in `SKILL.md` |
| 4. Click fallback | Signed/encrypted requests, captchas, file pickers, or when Rung 1 fails. | `scripts/step-<id>.click.mjs` exporting `default async (page, inputs) => ...` |

Every Rung 0b step keeps a Rung 1 (`.browser.mjs`) and/or Rung 4 (`.click.mjs`) fallback.

## Restricted ladder (`client-zero-storage` profile)

Rung 0a (`api-anything`) and Rung 0b (Tier 0 bare HTTP + session vault) are **disabled** and rejected by `run-step.mjs` and `validate-zero-storage.mjs`.

Compile steps only to pure browser-context ES modules (`step-<id>.mjs` exporting `async function run(ctx)`) using Rung 1 in-tab `fetch` or Rung 4 DOM actions (plus Rung 2/3 transforms):

```js
export async function run(ctx) {
  // ctx holds non-secret workflow inputs injected by the extension (e.g. ctx.storeName)
  const res = await fetch('/api/v2/app/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appName: ctx.storeName }),
  });
  if (!res.ok) throw new Error('create failed ' + res.status);
  const data = await res.json();
  return { appId: data.partner_id, appSecret: data.partner_key };
}
```

- Use only standard DOM/`fetch` APIs and injected non-secret values from `ctx`.
- Declare the gate (`login`, `otp`, `legal-choice`, `authorize`, or none) and the stuck-help endpoint in `workflow.yaml`; the compiler writes `pauseGate` and `driftFallback` into `workflow.json` ([workflow-yaml.md](workflow-yaml.md)). Mark each step that cannot be undone `irreversible: true`; the compiler refuses it without a gate.
- Return only official App Key / Secret / OAuth callback fields (`appId`, `appSecret`, `oauthCode`); never read or export `document.cookie`, `chrome.cookies`, `localStorage`, or `sessionStorage`.

## Tier 0 bare HTTP & session recovery (`personal` only)

`http-step.mjs` and `session-vault.mjs` execute Rung 0b steps against `~/.learn-skill/sessions/<origin-slug>.json` (`0700` dir, `0600` file):

```js
export default {
  tier: 0,
  origin: 'https://seller.example.com',
  auth: { header: 'Authorization', prefix: 'Bearer ', source: { type: 'localStorage', key: 'access_token' } },
  csrf: {
    header: 'x-csrf-token',
    sources: [
      { type: 'cookie', name: 'csrftoken' },
      { type: 'meta', url: 'https://seller.example.com/dashboard', metaName: 'csrf-token' },
    ],
  },
  dynamicHeaders: [{ header: 'x-shop-id', source: { type: 'localStorage', key: 'shop_id' } }],
  refreshRecipe: {
    url: '/api/auth/refresh',
    method: 'POST',
    tokenSource: { type: 'localStorage', key: 'refresh_token', bodyField: 'refreshToken' },
    tokenTarget: { type: 'localStorage', key: 'access_token', jsonPath: 'accessToken' },
  },
  request: (inputs) => ({ method: 'POST', url: 'https://seller.example.com/api/orders', query: { shop: inputs.shop }, body: { limit: 50 } }),
  check(data) {
    if (!Array.isArray(data.orders)) throw new Error('missing orders');
  },
};
```

- **Source types:** `cookie` (`name`), `localStorage` (`key`, optional `origin`), or HTML pre-flight `meta` / `input` / `html` (`url`, `metaName` / `inputName` / `regex`).
- **401 / login redirect:** If `refreshRecipe` exists in the vault or step, `http-step.mjs` executes it once, updates the vault (`0600`), and retries once. If refresh is absent or fails, `run-step.mjs` exits non-zero with structured `AUTH_REQUIRED` JSON: guide the person to sign in via Chrome, run `browser.mjs <workflow> save-session <origin>`, and retry.
- **403 / `CHECK_FAILED`:** `run-step.mjs` automatically falls back to Rung 1 (`.browser.mjs`) and then Rung 4 (`.click.mjs`), logging `fallback: true` in `~/.learn-skill/runs/<workflow>/steps.log`.

## Browser step rules (Rung 1 & Rung 4)

Rung 1 (`.browser.mjs`) and Rung 4 (`.click.mjs`) export a Playwright function `export default async (page, inputs) => result`:

```js
export default async (page, inputs) => {
  await page.goto('https://seller.example.com/search');
  return await page.evaluate(async ({ query }) => {
    const r = await fetch('/api/search?q=' + encodeURIComponent(query), { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error('search ' + r.status);
    return (await r.json()).items.map(({ id, name, price }) => ({ id, name, price }));
  }, inputs);
};
```

- Start browser steps with `page.goto` to the page the request came from so relative `fetch` hits the right site.
- Read per-form tokens from the page (`document.querySelector('input[name=csrf]').value`) at run time; never copy one from the trace.
- When data arrives as HTML (`[html, N chars]`), fetch inside the browser and parse with `DOMParser` using stable hooks (`data-*`, `js-*`, embedded JSON).
- Never replay preference-mutating clicks (tabs or filters that POST a preference); reach the same view with a GET URL and query params.
- Check signed-in state (page title or signed-in heading) and throw `"not signed in to <site>"` when missing.
- In click steps, wait until the list changes after a filter or search click rather than waiting for network idle.
- Return only the fields later steps use.

## Finding parameters with 2-sample diffing

Work from `diff-samples.mjs` and `trace-summary.mjs`, never raw traces:

```bash
node ~/.agents/skills/learn/scripts/diff-samples.mjs <sample-1> <sample-2>
```

`diff-samples.mjs` aligns requests across both runs and reports exact changing URL path segments, query parameters, and JSON/form body fields as `candidates[].slots` with all secrets redacted.

## Running steps & checks

Run compiled steps with:

```bash
node ~/.agents/skills/learn/scripts/run-step.mjs do-<workflow> ~/.agents/skills/do-<workflow>/scripts/step-<id>.mjs '<inputs-json>' [--profile=personal|client-zero-storage]
```

Put each step's validation inside `check(data, inputs)` (or throw inside the browser step) so `run-step.mjs` logs `CHECK_FAILED`, triggers Rung 1/4 fallback when fallback files exist, and exits non-zero if all fallbacks fail.
