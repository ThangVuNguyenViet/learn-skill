# learn

A cross-harness skill for **Pi** and **Claude Code** that learns a browser task from two example runs, compiles each step to the fastest reliable tier, and packages it as a reusable workflow.

Show the agent a task in Chrome ("watch me"), ask it to do the task ("do X and remember how"), or compile a zero-storage browser bundle (`--profile=client-zero-storage`). `/learn` checks `api-anything` first for public reads, diffs two recorded samples deterministically to find parameters, runs private authenticated steps as Tier 0 bare HTTP backed by a `0600` per-domain session vault, and falls back to Chrome automatically when bot checks block bare HTTP.

You approve every step table, every suggestion, and every save. Nothing that saves, sends, pays, or deletes runs without asking you first.

## Profiles

- **`personal` (default):** Checks `api-anything` first, compiles private steps to Tier 0 bare HTTP (`http-step.mjs` + `session-vault.mjs` at `~/.learn-skill/sessions/`), refreshes expired `401` sessions automatically when a refresh recipe exists (or pauses for Chrome re-auth), and falls back to Rung 1 in-page Chrome `fetch` / Rung 4 clicks on `403` bot blocks.
- **`client-zero-storage`:** Strictly disables `api-anything`, Tier 0 HTTP, and all disk/server session storage. Emits validated pure browser-context ES modules (`step-*.mjs`) and a `workflow.json` manifest with human pause gates (`login`, `otp`, `authorize`) and drift fallback metadata.

## Cross-harness layout

- Canonical workflows: `~/.agents/skills/do-<workflow>/` (`SKILL.md` + `scripts/step-*.mjs`, no OpenProse wrapper for sequential workflows)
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
| "what does my X do" | Shows the workflow's graph, step table, and recent run log |

## Development & tests

```bash
npm test
```

Runs `node --test test/*.test.mjs` covering:
1. **Seam 1:** Step runner, `0600` domain session vault, dynamic CSRF/header extraction, `401` refresh + `AUTH_REQUIRED`, `403` Rung 1 fallback, and `client-zero-storage` refusal.
2. **Seam 2:** Trace summarizer secret redaction/noise filtering and 2-sample parameter diffing.
3. **Seam 3:** Modular workflow packaging (`~/.agents/skills/do-*` + dual symlinks + `~/.learn-skill/` paths) and `client-zero-storage` bundle validation.
