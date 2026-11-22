# Compiling steps

For each recorded step, match the requests it caused using `diff-samples.mjs` (across two sample runs) and `trace-summary.mjs`, then move it to the cheapest rung allowed by the active profile that passes the step's check.

## The ladder (`personal` profile)

| Rung | When it fits | What you write |
|---|---|---|
| 0a. Catalog delegation | Public read matched in `api-anything` at intake or compile time. | `npx -y api-anything call <site> <op> ...` |
| 0b. Tier 0 bare HTTP | Authenticated or custom HTTP step whose inputs, headers, and CSRF source are known. | `scripts/step-<id>.mjs` exporting `{ tier: 0, origin, auth?, csrf?, request(inputs), parse?, check? }` |
| 1. In-page request | Tier 0 hits TLS/bot checks (`403`), or the request relies on live page state. | `scripts/step-<id>.browser.mjs` calling `fetch` inside `page.evaluate` |
| 2. Plain code | Deterministic decision or transform: filter, compare, format, total. | `scripts/step-<id>.mjs` exporting `tier = 2` and `async function run(inputs)` |
| 3. Judgment | Classify, summarise, or extract from free text with no deterministic rule. | Inline prompt instructions in `SKILL.md` |
| 4. Click fallback | Signed/encrypted requests, captchas, file pickers, or when Rung 1 fails. | `scripts/step-<id>.click.mjs` using `page` locators |

Every Rung 0b step keeps a Rung 1 (`.browser.mjs`) and/or Rung 4 (`.click.mjs`) fallback.

## Restricted ladder (`client-zero-storage` profile)

Rung 0a (`api-anything`) and Rung 0b (Tier 0 bare HTTP + session vault) are **disabled** and rejected by `run-step.mjs` and `validate-zero-storage.mjs`.

Compile steps only to pure browser-context ES modules (`step-<id>.mjs` exporting `async function run(ctx)`) using Rung 1 in-tab `fetch` or Rung 4 DOM actions (plus Rung 2/3 transforms):
- Use only standard DOM/`fetch` APIs and injected non-secret store values from `ctx`.
- Declare `pauseGate` (`"login"`, `"otp"`, `"authorize"`, or `null`) and `driftFallback` (`{ endpoint: "connections/guide/stuck", enabled: true }`) in the workflow spec.
- Return only official App Key / Secret / OAuth callback fields (`appId`, `appSecret`, `oauthCode`); never read or export `document.cookie`, `chrome.cookies`, or storage auth tokens.

## Tier 0 bare HTTP & session recovery (`personal` only)

`http-step.mjs` and `session-vault.mjs` execute Rung 0b steps against `~/.learn-skill/sessions/<origin-slug>.json` (`0700` dir, `0600` file):

- **Dynamic headers & CSRF:** Configure `auth` (`localStorage` or `cookie`) and `csrf` (`cookie`, `localStorage`, or lightweight HTML pre-flight `meta`/`input` extraction) on the step object.
- **401 / login redirect:** If `refreshRecipe` exists in the vault or step, `http-step.mjs` executes it once, updates the vault (`0600`), and retries once. If refresh is absent or fails, `run-step.mjs` exits non-zero with structured `AUTH_REQUIRED` JSON: guide the person to sign in via Chrome, run `browser.mjs <workflow> save-session <origin>`, and retry.
- **403 / bot-block:** `run-step.mjs` automatically falls back to Rung 1 (`.browser.mjs`) and then Rung 4 (`.click.mjs`), logging `fallback: true` in `~/.learn-skill/runs/<workflow>/steps.log`.

## Finding parameters with 2-sample diffing

Work from `diff-samples.mjs` and `trace-summary.mjs`, never raw traces:

```bash
node ~/.agents/skills/learn/scripts/diff-samples.mjs <trace-dir-1> <trace-dir-2>
```

`diff-samples.mjs` aligns requests across both runs and reports exact changing URL path segments, query parameters, and JSON/form body fields as `candidates[].slots` with all secrets redacted.

## Running steps & checks

Run compiled steps with:

```bash
node ~/.agents/skills/learn/scripts/run-step.mjs do-<workflow> ~/.agents/skills/do-<workflow>/scripts/step-<id>.mjs '<inputs-json>' [--profile=personal|client-zero-storage]
```

Put each step's validation inside `check(data, inputs)` (or throw inside the browser step) so `run-step.mjs` exits non-zero and triggers fallback when the page or response drifts.
