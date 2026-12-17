---
name: learn
description: "Use for \"watch me do this\", \"learn this task\", \"do X and remember how\", \"save what you just did as a workflow\", \"combine workflow A and B\", \"is there a better way to do this\", \"explain / what does my <workflow> do\", or \"--profile=client-zero-storage\". Compiles browser tasks into modular workflows across Pi and Claude Code."
---

# Learn

Dual-profile browser-to-API workflow compiler. Canonical workflows live at `~/.agents/skills/do-<workflow>/` (symlinked to `~/.claude/skills/` and `~/.pi/agent/skills/`), with shared run state under `~/.learn-skill/`.

Profiles:
- `personal` (default): checks `api-anything` first, compiles private steps to Tier 0 bare HTTP with a `0600` per-domain session vault, and falls back to Chrome on bot blocks.
- `client-zero-storage`: disables `api-anything`, Tier 0 HTTP, and all disk/server session storage. The source of truth is a `workflow.yaml`; `compile-workflow.mjs` turns it into validated browser-context ES modules for CareHub's Chrome Extension and a `graph.json` that end users see. See [references/workflow-yaml.md](references/workflow-yaml.md).

Chrome profile awareness: the person may have several Chrome profiles (work, personal). Recording attaches to one of them, picked with `scripts/chrome-profiles.mjs` and `--chrome-profile` (see [references/recording.md](references/recording.md) § Setup); the extension token is stored per profile.

Speak in the person's words in every profile: steps, pages, "instantly", "I'll ask you first". People see graphs and plain sentences, never code, file names, selectors or step ids. Technical words stay in files. The person approves every step table, proposal, and save.

## Branches

| Asked | Branch |
|---|---|
| "watch me…" / "do X and remember how" / "save what you just did" | **record**: [references/recording.md](references/recording.md) |
| "combine A and B" / recording repeats an existing workflow | **compose**: [references/compose.md](references/compose.md) |
| "is there a better way" | **improve**: [references/improve.md](references/improve.md) |
| "what does my X do" / "show me X" | **explain**: [references/explain.md](references/explain.md), answered as the graph in plain words |
| After any workflow run | **retro**: [references/retro.md](references/retro.md) |

## Flow (record)

1. **Check catalog & set up.** In `personal` mode, run `npx -y api-anything@0.7.0 search <site/task>` first. If catalog ops cover the entire task, skip Steps 2–3 and go straight to Step 4. Otherwise follow [references/recording.md](references/recording.md) § Setup. Done when catalog ops cover the task or Chrome is attached.
2. **Record.** Follow [references/recording.md](references/recording.md) for the mode. Record two samples with distinct inputs (`example1`, `example2`) into separate `sample-1/` and `sample-2/` trace folders when the task takes parameters, or one sample when parameterless. Done when each trace folder holds `.network` files and you have the step list.
3. **Summarise & diff.** Run `node ~/.agents/skills/learn/scripts/diff-samples.mjs <sample-1> <sample-2>` (for 2 samples) or `node ~/.agents/skills/learn/scripts/trace-summary.mjs <trace-dir>` (for 1 sample); work from their redacted output alone. Done when requests and changing parameter slots are identified.
4. **Compile each step.** Follow [references/compiling.md](references/compiling.md). Done when every step has a rung, a check, and—for Rung 0b/1 steps—a fallback (or pause gate in `client-zero-storage`). In `client-zero-storage`, write the steps into `workflow.yaml` first, with a gate before every step that cannot be undone.
5. **Look for better ways.** In `personal` mode, follow [references/improve.md](references/improve.md). Done when you hold up to three proposals or one line saying the recording is already best.
6. **Retro before saving.** Follow [references/retro.md](references/retro.md) § Before saving. Done when the person approves the step table and each proposal.
7. **Package & validate.** Follow [references/workflow-package.md](references/workflow-package.md): `package-workflow.mjs` for `personal`, `compile-workflow.mjs` for `client-zero-storage`. Done when the skill (with dual symlinks) or the validated zero-storage bundle with its `graph.json` is written.
8. **Verify & clean up.** In `personal` mode, run two live checks with different inputs (confirming one real save if mutating), delete trace folders, and tell the person the workflow name and trigger phrase. In `client-zero-storage`, verify `validate-zero-storage.mjs` passes on the bundle, delete trace folders, and report the bundle path, the graph in plain words (`compile-workflow.mjs <workflow.yaml> --explain`), and the `graph.json` path.

## Guardrails

- Ask the person before every step that saves, sends, pays, or deletes, in generated workflows too.
- In `personal` mode, store captured sessions only in `0600` per-domain vaults (`~/.learn-skill/sessions/`); in `client-zero-storage`, keep all credentials inside Chrome and pass `validate-zero-storage.mjs`.
- Automate only sites and accounts the person is allowed to automate; stop at captchas or bot checks for the person to complete.
- Recompiling a workflow that others build on regenerates dependents too (see compose).

## When not to use

- Desktop apps outside the browser: say it can't learn those yet.
- A one-off task the person won't repeat: just do it.
- Tasks covered by an official app connector (Google Sheets, Gmail, Slack): use the connector instead.
