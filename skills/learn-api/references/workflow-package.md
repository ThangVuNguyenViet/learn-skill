# Workflow package

## Layout

Sequential workflows compile to a thin `SKILL.md` and modular `scripts/step-*.mjs` files with **no OpenProse wrapper**. Only when `hasParallel: true` does `package-workflow.mjs` emit `do-<workflow>.prose.md` (using `spec.prose` if provided, or generating a `parallel:` block) and reference it from `SKILL.md`.

```
~/.agents/skills/do-<workflow>/
├── SKILL.md                        # trigger phrases, parameters, graph, step order, approval gates
├── do-<workflow>.prose.md          # emitted only when spec.hasParallel is true
└── scripts/
    ├── step-<id>.mjs               # Tier 0 HTTP (tier: 0), Rung 2 code (tier: 2), or Rung 1/4 browser step
    ├── step-<id>.browser.mjs       # optional Rung 1 fallback for Tier 0 steps
    └── step-<id>.click.mjs         # optional Rung 4 click fallback
```

Dual symlinks make every learned workflow available identically in Claude Code and Pi:
- `~/.claude/skills/do-<workflow>` → `~/.agents/skills/do-<workflow>`
- `~/.pi/agent/skills/do-<workflow>` → `~/.agents/skills/do-<workflow>`

Shared runtime state lives under `~/.learn-skill/`:
- `~/.learn-skill/runs/do-<workflow>/` (`out/step-<id>.json`, `steps.log`, `profile/`)
- `~/.learn-skill/sessions/<origin-slug>.json` (`0600` per-domain session vaults)
- `~/.learn-skill/.extension-token`

Package a workflow from a compiled spec JSON:

```bash
node ~/.agents/skills/learn-api/scripts/package-workflow.mjs --spec <spec.json>
```

If a skill of that name exists, packaging stops with `NAME_TAKEN` and changes nothing. Ask the person, then add `--replace`.

Rules for generated `SKILL.md`:
- Run steps inline in the active conversation; pass large step outputs by file path (`~/.learn-skill/runs/do-<workflow>/out/step-<id>.json`), never inline through chat.
- Every step that saves, sends, pays, or deletes starts with an explicit confirmation gate showing what will be sent.
- Include `browser.mjs start/stop` instructions when the workflow uses Rung 1/4 steps or browser fallbacks, and `AUTH_REQUIRED` recovery instructions when it uses Tier 0 steps.
- End with a pointer to `~/.agents/skills/learn-api/references/retro.md` § After a run.

## `<spec.json>` schema

```json
{
  "name": "daily-report",
  "title": "Daily campaign report",
  "description": "Use for \"daily report\". Builds the daily campaign report.",
  "origin": "https://ads.example.com",
  "hasParallel": false,
  "parameters": [{ "name": "date", "description": "Report date", "required": true }],
  "returns": [{ "name": "report", "description": "Campaigns that dropped" }],
  "steps": [
    {
      "id": "fetch-metrics",
      "title": "Fetch campaign metrics",
      "rung": "0b",
      "mutates": false,
      "approvalAction": "save",
      "code": "export default { tier: 0, ... };",
      "fallbackCode": "export default async (page, inputs) => ...;",
      "clickFallbackCode": "export default async (page, inputs) => ...;"
    },
    {
      "id": "public-lookup",
      "title": "Lookup public rates",
      "rung": "0a",
      "site": "fx",
      "op": "rates",
      "argsTemplate": "--base USD"
    }
  ]
}
```
