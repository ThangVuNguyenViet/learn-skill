---
name: learn-api
description: "Turn a browser task into a fast workflow that calls the site's own requests directly, with the browser only as fallback. Use for \"/learn-api\", \"make my X faster\", \"run this without a browser\", \"fix my fast X\", \"do this for hundreds of items\", or \"find the requests behind this page\". Needs Node, Chrome and the Playwright Extension. For ordinary \"watch me\" and \"remember how to do X\" asks, use learn."
---

# Learn API

The fast lane beside [`learn`](../learn/SKILL.md). `learn` drives the page with the agent's own browser and needs no setup. This skill records the requests behind the page and replays them directly, which is quicker and holds up in bulk, and costs a one-time setup (Node, the Playwright Extension, a saved sign-in on this computer).

Use it when the person asks for it, or accepts it after `learn` proved too slow. If they only want a task remembered, use `learn`.

Workflows live at `~/.agents/skills/do-<workflow>/` (symlinked to `~/.claude/skills/` and `~/.pi/agent/skills/`), with run state under `~/.learn-skill/`.

The person may have several Chrome profiles (work, personal). Recording attaches to one, picked with `scripts/chrome-profiles.mjs` and `--chrome-profile` (see [references/recording.md](references/recording.md) § Setup); the extension token is stored per profile.

Speak in the person's words: steps, pages, "instantly", "I'll ask you first". People see graphs and plain sentences, never code, file names, selectors or step ids. The person approves every step table, proposal, and save.

## Branches

| Asked | Branch |
|---|---|
| "watch me…" / "do X and remember how" / "save what you just did", as a fast workflow | **record**: [references/recording.md](references/recording.md) |
| "make my X faster" | **record** in agent mode, with the steps of the saved `do-x` as the list. Save the result as `do-x-fast` and leave `do-x` as it is |
| "fix / change my X", where `do-x` has a `scripts/` folder | Re-record only that step ([references/recording.md](references/recording.md)), compile it, package again with `--replace`, and verify |
| "combine A and B" / recording repeats an existing workflow | **compose**: [references/compose.md](references/compose.md) |
| "is there a better way" | **improve**: [references/improve.md](references/improve.md) |
| "what does my X do" / "show me X" | **explain**: [references/explain.md](references/explain.md) |
| After any workflow run | **retro**: [references/retro.md](references/retro.md) |

## Flow (record)

1. **Check catalog & set up.** Run `npx -y api-anything@0.7.0 search <site/task>` first. If catalog ops cover the entire task, skip Steps 2–3 and go straight to Step 4. Otherwise follow [references/recording.md](references/recording.md) § Setup. Done when catalog ops cover the task or Chrome is attached.
2. **Record.** Follow [references/recording.md](references/recording.md) for the mode. Record two samples with distinct inputs (`example1`, `example2`) into separate `sample-1/` and `sample-2/` trace folders when the task takes parameters, or one sample when parameterless. Done when each trace folder holds `.network` files and you have the step list.
3. **Summarise & diff.** Run `node ~/.agents/skills/learn-api/scripts/diff-samples.mjs <sample-1> <sample-2>` (for 2 samples) or `node ~/.agents/skills/learn-api/scripts/trace-summary.mjs <trace-dir>` (for 1 sample); work from their redacted output alone. Done when requests and changing parameter slots are identified.
4. **Compile each step.** Follow [references/compiling.md](references/compiling.md). Done when every step has a rung and a check, and every Rung 0b/1 step has a fallback.
5. **Look for better ways.** Follow [references/improve.md](references/improve.md). Done when you hold up to three proposals or one line saying the recording is already best.
6. **Retro before saving.** Follow [references/retro.md](references/retro.md) § Before saving. Done when the person approves the step table and each proposal.
7. **Package.** Follow [references/workflow-package.md](references/workflow-package.md). If the name is taken, ask the person before replacing it. Done when the skill and its symlinks are written.
8. **Verify & clean up.** Run two live checks with different inputs (confirming one real save if mutating), delete trace folders, and tell the person the workflow name and trigger phrase.

## Guardrails

- Ask the person before every step that saves, sends, pays, or deletes, in generated workflows too.
- Store captured sessions only in `0600` per-domain vaults (`~/.learn-skill/sessions/`).
- Automate only sites and accounts the person is allowed to automate; stop at captchas or bot checks for the person to complete.
- Recompiling a workflow that others build on regenerates dependents too (see compose).

## When not to use

- The person wants a task remembered and has not asked for speed: use `learn`.
- Desktop apps outside the browser: say it can't learn those yet.
- Tasks covered by an official app connector (Google Sheets, Gmail, Slack): use the connector instead.
