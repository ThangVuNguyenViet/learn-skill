# learn

A cross-harness skill for **Pi** and **Claude Code** that learns a browser task from example runs, compiles each step to the fastest reliable tier, and packages it as a reusable workflow.

Show the agent a task in Chrome ("watch me"), ask it to do the task ("do X and remember how"), or compile a zero-storage browser bundle (`--profile=client-zero-storage`). `/learn` checks [`api-anything`](https://github.com/goodnight000/api-anything) (a community CLI catalog of public site API operations, by one outside maintainer; pinned to 0.7.0) first for public reads, diffs two recorded samples deterministically to find parameters, runs private authenticated steps as Tier 0 bare HTTP backed by a `0600` per-domain session vault, and falls back to Chrome automatically when bot checks block bare HTTP.

You approve every step table, every suggestion, and every save. Nothing that saves, sends, pays, or deletes runs without asking you first.

## Install

Prerequisites: **Node.js >= 20**, **Google Chrome**, and the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm).

1. Install the skill globally (or symlink `skills/learn` into `~/.agents/skills/learn`, `~/.claude/skills/learn`, and `~/.pi/agent/skills/learn`):
   ```bash
   npx skills add ThangVuNguyenViet/learn-skill -g -y
   ```
   Or from a local clone:
   ```bash
   mkdir -p ~/.agents/skills ~/.claude/skills ~/.pi/agent/skills
   ln -sfn "$(pwd)/skills/learn" ~/.agents/skills/learn
   ln -sfn ~/.agents/skills/learn ~/.claude/skills/learn
   ln -sfn ~/.agents/skills/learn ~/.pi/agent/skills/learn
   ```
2. Click **Add to Chrome** on the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) in your usual Chrome profile.
3. Say `"watch me"` in Pi or Claude Code. When prompted, paste the extension's connection token once (saved to `~/.learn-skill/.extension-token` with `0600` permissions).

## Profiles

- **`personal` (default):** Checks `api-anything` first, compiles private steps to Tier 0 bare HTTP (`http-step.mjs` + `session-vault.mjs` at `~/.learn-skill/sessions/`), refreshes expired `401` sessions automatically when a refresh recipe exists (or pauses for Chrome re-auth), and falls back to Rung 1 in-page Chrome `fetch` / Rung 4 clicks on `403` bot blocks.
- **`client-zero-storage`:** Profile for CareHub's Companion Chrome Extension where merchant credentials never leave the browser. Strictly disables `api-anything`, Tier 0 HTTP, and all disk/server session storage; emits validated pure browser-context ES modules (`step-*.mjs`) and a `workflow.json` manifest with human pause gates (`login`, `otp`, `authorize`) and drift fallback metadata.

## Cross-harness layout

- Canonical workflows: `~/.agents/skills/do-<workflow>/` (`SKILL.md` + `scripts/step-*.mjs`; sequential workflows omit OpenProse, while workflows with `hasParallel: true` emit an optional `<skillName>.prose.md` for OpenProse parallel execution)
- Dual symlinks: `~/.claude/skills/do-<workflow>` and `~/.pi/agent/skills/do-<workflow>`
- Shared runtime state: `~/.learn-skill/` (`runs/`, `sessions/`, `bundles/`, `.extension-token`)

## Use

| Say | What happens |
|---|---|
| "watch me do this" | You work in the *Playwright* tab group in Chrome; `/learn` records and compiles it |
| "do X and remember how" | The agent does the task while recording it |
| "save what you just did" | Replays a past session's browser steps and learns them |
| "combine my A and B workflows" | Builds a workflow reusing both `do-a` and `do-b` step scripts |
| "is there a better way to do this" | Researched suggestions; you pick |
| "what does my X do" | Describes the workflow's graph in plain words (never code), with its steps and recent run log |

## Limits

- Browser tasks only; desktop apps outside Chrome are not supported.
- In your own Chrome, only tabs in the *Playwright* tab group are recorded. Links opened from those tabs join it; drag any other tab into the group before using it.
- Steps protected by signed requests, captchas, or file pickers stay as clicks.
- `client-zero-storage` never writes cookies, tokens, or session vaults to disk.
- `client-zero-storage` workflows are written as `workflow.yaml` and compiled with `compile-workflow.mjs` into the extension bundle plus a `graph.json` for CareHub to draw ([schema](skills/learn/references/graph-schema.md)).

## Development & tests

```bash
npm test
```

Runs `node --test test/*.test.mjs` covering:
1. **Seam 1:** Step runner, `defaultPlaywrightAdapter`, `0600` domain session vault, `browser.mjs save-session` domain filtering, dynamic CSRF/header extraction, cross-origin redirect stripping, `401` refresh + `AUTH_REQUIRED`, `403`/`CHECK_FAILED` Rung 1/4 fallback, and `client-zero-storage` refusal.
2. **Seam 2:** Trace summarizer secret redaction/noise filtering and 2-sample parameter diffing.
3. **Seam 3:** Modular workflow packaging (`~/.agents/skills/do-*` + dual symlinks + `~/.learn-skill/` paths) and `client-zero-storage` bundle validation.
