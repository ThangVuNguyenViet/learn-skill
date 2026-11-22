# Workflow package

## Personal profile layout

Sequential workflows compile to a thin `SKILL.md` and modular `scripts/step-*.mjs` files with **no OpenProse wrapper** (OpenProse `.prose.md` is optional only when a workflow explicitly uses `parallel` blocks).

```
~/.agents/skills/do-<workflow>/
├── SKILL.md                        # trigger phrases, parameters, Mermaid graph, step order, approval gates
└── scripts/
    ├── step-<id>.mjs               # Tier 0 HTTP (tier: 0), Rung 2 code (tier: 2), or Rung 1/4 browser step
    ├── step-<id>.browser.mjs       # optional Rung 1 fallback for Tier 0 steps
    └── step-<id>.click.mjs         # optional Rung 4 click fallback
```

Dual symlinks make every learned workflow available identically in Claude Code and Pi:
- `~/.claude/skills/do-<workflow>` → `~/.agents/skills/do-<workflow>`
- `~/.pi/agent/skills/do-<workflow>` → `~/.agents/skills/do-<workflow>`

Shared runtime state lives under `~/.learn-skill/`:
- `~/.learn-skill/runs/do-<workflow>/` (`out/<step>.json`, `steps.log`, `profile/`)
- `~/.learn-skill/sessions/<origin-slug>.json` (`0600` per-domain session vaults, `personal` mode only)
- `~/.learn-skill/.extension-token`

Package a `personal` workflow from a compiled spec JSON:

```bash
node ~/.agents/skills/learn/scripts/package-workflow.mjs --spec <spec.json>
```

Rules for generated `SKILL.md`:
- Run steps inline in the active conversation; pass large step outputs by file path (`~/.learn-skill/runs/do-<workflow>/out/<step>.json`), never inline through chat.
- Every step that saves, sends, pays, or deletes starts with an explicit confirmation gate showing what will be sent.
- End with a pointer to `~/.agents/skills/learn/references/retro.md` § After a run.

## `client-zero-storage` extension bundle layout

For CareHub's Companion Chrome Extension (`--profile=client-zero-storage`), `package-workflow.mjs` emits a self-contained bundle (default `~/.learn-skill/bundles/<workflow>/` or `--out-dir <dir>`):

```
<bundle-dir>/
├── workflow.json                   # step order, pauseGates (login/otp/authorize), outputs, driftFallback
└── step-<id>.mjs                   # pure browser-context ES modules exporting async function run(ctx)
```

Package and validate a zero-storage bundle:

```bash
node ~/.agents/skills/learn/scripts/package-workflow.mjs --spec <spec.json> --profile=client-zero-storage --out-dir <dir>
node ~/.agents/skills/learn/scripts/validate-zero-storage.mjs <dir>
```

`package-workflow.mjs` runs `validate-zero-storage.mjs` before writing the final bundle and rejects any bundle containing Node built-ins, Tier 0 HTTP runners, `api-anything`, session vaults, or cookie/token exfiltration (`document.cookie`, `chrome.cookies`, `localStorage.getItem`, etc.).
