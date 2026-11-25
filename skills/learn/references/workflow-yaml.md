# workflow.yaml

`workflow.yaml` is the source of truth for a `client-zero-storage` workflow. One file compiles to the runner bundle and to the graph people see:

```bash
node ~/.agents/skills/learn/scripts/compile-workflow.mjs <workflow.yaml> --out <bundle-dir> [--mermaid]
node ~/.agents/skills/learn/scripts/compile-workflow.mjs <workflow.yaml> --check
node ~/.agents/skills/learn/scripts/compile-workflow.mjs <workflow.yaml> --explain [--lang vi]
```

`--out` writes `workflow.json`, `step-<id>.mjs`, `graph.json` (and `graph.mmd` with `--mermaid`), then runs `validate-zero-storage.mjs` on the folder. `--explain` prints the graph as numbered plain sentences. Exit code 1 lists each broken rule on stderr as `rule<TAB>path<TAB>message`.

## Fields

```yaml
id: tiktok-shop                       # lowercase words joined by hyphens
title: {vi: "Thiết lập TikTok Shop", en: "TikTok Shop Setup"}
version: "1.0.0"
platform: tiktok
entry: https://partner.tiktokshop.com/
stuckHelp: connections/guide/stuck    # stuck-help endpoint for page drift
outputs: [appId, secret, serviceId]   # official keys only
steps:
  - id: register-login                # unique; internal, never shown
    guide: register                   # optional: CareHub guide step this belongs to
    kind: navigate                    # navigate | fill | click | read | pause
    title: {vi: "...", en: "..."}     # the label people see
    gate:                             # the person acts here
      reason: login                   # login | otp | legal-choice | authorize
      prompt: {vi: "...", en: "..."}
    irreversible: true                # cannot be undone: needs a gate (see below)
    url: https://...                  # page for this step; defaults to entry
    inputs: [carehub-email]           # non-secret values the extension injects
    outputs: [roleName]               # what the step returns
    expects: {host: example.com, selectors: ["#ready"]}
    module: modules/register-login.mjs  # page code; required for fill, click, read
    rung: 4                           # 1 or 4, default 4
    stuckHelp: false                  # optional: turn stuck-help off for this step
    next: other-step                  # default is the following step; empty ends the workflow
    branches:                         # a choice; replaces next
      - {when: {vi: "...", en: "..."}, to: other-step}
```

The file uses a YAML subset: block maps and lists, one-line `[a, b]` and `{k: v}`, quoted or plain scalars, `#` comments. Anchors, tags, block scalars and several documents fail with a line number. Quote any text that holds a colon.

## What the compiler rejects

- Any field named like a cookie, session, storage state, token, password, credential or authorization header, anywhere in the file. Unknown fields fail too.
- Top-level `outputs` outside `appId`, `appSecret`, `secret`, `serviceId`, `oauthCode`. Only a `read` step may return those keys.
- Unreachable steps and edges to unknown steps.
- An `irreversible` step with no gate on itself and a route to it that passes no gated step first.
- Labels, prompts and branch text that show code (file names, selectors, URLs, function calls, camelCase or snake_case identifiers, markup) or contain a secret (API key, JWT, bearer token, `password=...`, long token-like strings).
- A `fill`, `click` or `read` step with no `module`. `navigate` and `pause` steps without one get a generated module that checks the host and `expects.selectors`, then returns `true` for each declared output.
- Module code that breaks `validate-zero-storage.mjs` (Node built-ins, cookie or storage access, Tier 0 or vault references).

## Mapping to workflow.json

The compiled manifest keeps the runner's existing format. `gate.reason: legal-choice` becomes `pauseGate: "legal"`. `next` and `branches` are written to a step only when the flow is not the plain list order. `kind` and `irreversible` appear only in `graph.json` and the validator. `expects` appears only in generated modules. Step modules are copied to `step-<id>.mjs`; people never see them.
