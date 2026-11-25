# graph.json schema

`compile-workflow.mjs` writes `graph.json` next to `workflow.json`. CareHub renders it for end users, so every string in it is plain words in Vietnamese and English. It holds no code, file names, selectors or URLs.

```json
{
  "version": 1,
  "id": "tiktok-shop",
  "title": { "vi": "Thiết lập TikTok Shop", "en": "TikTok Shop Setup" },
  "start": "register-login",
  "nodes": [
    { "id": "register-login", "label": { "vi": "Đăng nhập TikTok Shop Partner Center", "en": "Sign in to TikTok Shop Partner Center" }, "kind": "navigate", "guideStepId": "register", "gate": "login" }
  ],
  "edges": [
    { "from": "register-login", "to": "register-category" },
    { "from": "choose", "to": "sign-up", "label": { "vi": "Chưa có tài khoản", "en": "No account yet" } }
  ]
}
```

| Field | Meaning |
|---|---|
| `version` | Schema version. Always `1`. |
| `id`, `title` | The workflow's id and its name in both languages. |
| `start` | Id of the first node. Every node is reachable from it. |
| `nodes[].id` | Step id, the same id `workflow.json` uses. Use it to find a node and highlight the current step. Never show it. |
| `nodes[].label` | `{ vi, en }` text to draw in the node. |
| `nodes[].guideStepId` | Required. The CareHub setup step id the node belongs to; the same value `workflow.json` carries. Group nodes by it and map the runner's progress onto the setup guide. Never show it. |
| `nodes[].kind` | `navigate`, `fill`, `click`, `read` or `pause`. Choose an icon from it. |
| `nodes[].gate` | Present when the person acts here: `login`, `otp`, `legal-choice` or `authorize`. Draw the node as "your turn". |
| `edges[]` | `from` and `to` are node ids. An edge with `label` is one branch of a choice; show its `{ vi, en }` text on the line. |

Rendering rules for CareHub:

- Highlight the current step by matching the runner's current step id to `nodes[].id`. Steps before it in graph order are done.
- A workflow may branch and may contain a loop. Do not assume the graph is a straight line.
- `gate` values map to the manifest's `pauseGate` as `legal-choice` to `legal`; the other three are identical.
- A step in `workflow.json` may carry `next` (a step id, or null to end) or `branches` (`[{ "to": "<step id>" }]`, in the same order as the graph's labelled edges). Without either, the next step in list order runs. The extension must follow them; the graph and the manifest describe the same flow.
- Mermaid text (`graph.mmd`, written with `--mermaid`) is for documentation only. Render from `graph.json`.
