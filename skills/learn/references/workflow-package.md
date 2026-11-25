# Workflow package

## Personal profile layout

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
- `~/.learn-skill/sessions/<origin-slug>.json` (`0600` per-domain session vaults, `personal` mode only)
- `~/.learn-skill/.extension-token`

Package a `personal` workflow from a compiled spec JSON:

```bash
node ~/.agents/skills/learn/scripts/package-workflow.mjs --spec <spec.json>
```

Rules for generated `SKILL.md`:
- Run steps inline in the active conversation; pass large step outputs by file path (`~/.learn-skill/runs/do-<workflow>/out/step-<id>.json`), never inline through chat.
- Every step that saves, sends, pays, or deletes starts with an explicit confirmation gate showing what will be sent.
- Include `browser.mjs start/stop` instructions when the workflow uses Rung 1/4 steps or browser fallbacks, and `AUTH_REQUIRED` recovery instructions when it uses Tier 0 steps.
- End with a pointer to `~/.agents/skills/learn/references/retro.md` § After a run.

## `client-zero-storage` extension bundle layout

For CareHub's Companion Chrome Extension (`--profile=client-zero-storage`), write `workflow.yaml` first and compile it (see [workflow-yaml.md](workflow-yaml.md)):

```bash
node ~/.agents/skills/learn/scripts/compile-workflow.mjs <workflow.yaml> --out <bundle-dir>
```

The bundle gains a `graph.json` for CareHub to draw (schema in [graph-schema.md](graph-schema.md)). The older spec-JSON route below still works for a bundle with no graph; `package-workflow.mjs` emits a self-contained bundle (default `~/.learn-skill/bundles/<workflow>/` or `--out-dir <dir>`):

```
<bundle-dir>/
├── workflow.json                   # step order, pauseGates (login/otp/legal/authorize), outputs, driftFallback
├── graph.json                      # compile-workflow.mjs only: the graph people see
└── step-<id>.mjs                   # pure browser-context ES modules exporting async function run(ctx)
```

Package and validate a zero-storage bundle:

```bash
node ~/.agents/skills/learn/scripts/package-workflow.mjs --spec <spec.json> --profile=client-zero-storage --out-dir <dir>
node ~/.agents/skills/learn/scripts/validate-zero-storage.mjs <dir>
```

`package-workflow.mjs` runs `validate-zero-storage.mjs` before writing the final bundle and rejects any bundle containing Node built-ins (static or dynamic `import`), Tier 0 HTTP runners, `api-anything`, session vaults, or cookie/token exfiltration (`document.cookie`, `chrome.cookies`, `localStorage`/`sessionStorage` access, etc.).

## `<spec.json>` schema

```json
{
  "name": "daily-report",
  "title": "Daily campaign report",
  "description": "Use for \"daily report\". Builds the daily campaign report.",
  "profile": "personal",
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

For `--profile=client-zero-storage`, include top-level `platform`, `outputs` (e.g. `["appId", "appSecret", "oauthCode"]`), and `driftFallback` (`{ "endpoint": "connections/guide/stuck", "enabled": true }`), and per-step `pauseGate` (`"login" | "otp" | "authorize" | null`), `inputs`, `outputs`, `driftFallback`, and `code` (`export async function run(ctx) { ... }`).
