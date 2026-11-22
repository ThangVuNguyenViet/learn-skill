---
name: learn
description: "Use for \"watch me do this\", \"learn this task\", \"do X and remember how\", \"save what you just did as a workflow\", \"combine workflow A and B\", \"is there a better way to do this\", \"explain / what does my <workflow> do\", or \"--profile=client-zero-storage\". Compiles browser tasks into modular workflows across Pi and Claude Code."
---

# Learn

Dual-profile browser-to-API workflow compiler. Canonical workflows live at `~/.agents/skills/do-<workflow>/` (symlinked to `~/.claude/skills/` and `~/.pi/agent/skills/`), with shared run state under `~/.learn-skill/`.

Profiles:
- `personal` (default): checks `api-anything` first, compiles private steps to Tier 0 bare HTTP with a `0600` per-domain session vault, and falls back to Chrome on bot blocks.
- `client-zero-storage`: disables `api-anything`, Tier 0 HTTP, and all disk/server session storage; emits validated browser-context ES modules for CareHub's Chrome Extension.

In `personal` mode, speak in the person's words: steps, pages, "instantly", "I'll ask you first". Technical words stay in files. The person approves every step table, proposal, and save.

## Branches

| Asked | Branch |
|---|---|
| "watch me…" / "do X and remember how" / "save what you just did" | **record**: [references/recording.md](references/recording.md) |
| "combine A and B" / recording repeats an existing workflow | **compose**: [references/compose.md](references/compose.md) |
| "is there a better way" | **improve**: [references/improve.md](references/improve.md) |
| "what does my X do" / "show me X" | **explain**: [references/explain.md](references/explain.md) |
| After any workflow run | **retro**: [references/retro.md](references/retro.md) |

## Flow (record)

1. **Check catalog & set up.** In `personal` mode, run `npx -y api-anything search <site/task>` first to reuse or blend existing operations. Follow [references/recording.md](references/recording.md) § Setup. Done when Chrome is attached or catalog ops cover the task.
2. **Record two samples.** Follow [references/recording.md](references/recording.md) for the mode using two distinct inputs (`example1`, `example2`). Done when both trace folders hold `.network` files and you have the step list.
3. **Summarise & diff.** Run `trace-summary.mjs` and `diff-samples.mjs` on the trace folders; work from their redacted output alone. Done when changing parameter slots are identified.
4. **Compile each step.** Follow [references/compiling.md](references/compiling.md). Done when every step has a rung, a check, and a fallback (or pause gate in `client-zero-storage`).
5. **Look for better ways.** In `personal` mode, follow [references/improve.md](references/improve.md). Done when you hold up to three proposals or one line saying the recording is already best.
6. **Retro before saving.** Follow [references/retro.md](references/retro.md) § Before saving. Done when the person approves the step table and each proposal.
7. **Package & validate.** Follow [references/workflow-package.md](references/workflow-package.md) using `package-workflow.mjs`. Done when the skill (with dual symlinks) or validated zero-storage bundle is written.
8. **Verify & clean up.** Run two live checks with different inputs (confirming one real save if mutating), delete trace folders, and tell the person the workflow name and trigger phrase.

## Guardrails

- Ask the person before every step that saves, sends, pays, or deletes, in generated workflows too.
- In `personal` mode, store captured sessions only in `0600` per-domain vaults (`~/.learn-skill/sessions/`); in `client-zero-storage`, keep all credentials inside Chrome and pass `validate-zero-storage.mjs`.
- Automate only sites and accounts the person is allowed to automate; stop at captchas or bot checks for the person to complete.
- Recompiling a workflow that others build on regenerates dependents too (see compose).

## When not to use

- Desktop apps outside the browser: say it can't learn those yet.
- A one-off task the person won't repeat: just do it.
- Tasks covered by an official app connector (Google Sheets, Gmail, Slack): use the connector instead.
