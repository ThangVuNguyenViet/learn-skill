# Recording

`pw` below means `npx -y playwright@1.64.1 cli -s=<session> … 2>&1 | sed -E 's/token=[A-Za-z0-9_-]+/token=[redacted]/g'`: attached sessions print the extension's connection URL, token included. Use one session name per recording (`learn-<workflow>`), and run every command from a fresh scratchpad folder: the CLI writes `.playwright-cli/` (snapshots) into the current folder.

## Intake check (`personal` mode only)

Before launching Playwright recording in `personal` mode, query the shared catalog:

```bash
npx -y api-anything search "<site or task>"
```

If matching operations exist, offer to reuse them directly or blend them with private authenticated steps in the same workflow. Skip this step in `--profile=client-zero-storage`.

## Setup

Once per computer. Run every command yourself; the person only does the steps marked for them.

1. `node --version` prints 20 or later. If not, ask the person to install Node from nodejs.org and walk them through it.
2. Install Playwright's Chrome channel if missing: `npx -y playwright@1.64.1 cli install-browser chrome`. (OpenProse is optional and only needed if a workflow explicitly uses `parallel` blocks.)
3. The person adds **Playwright Extension** to their main Chrome profile from https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm. Walk them through it; you cannot install it for them. Check: `~/Library/Application Support/Google/Chrome/Default/Extensions/mmlmfjhmonkocbjadbfplnigmagldckm` exists.
4. The extension shows a connection token. Ask the person to paste it, then save it with `mkdir -p ~/.learn-skill; umask 077; printf '%s' '<token>' > ~/.learn-skill/.extension-token` and repeat it nowhere. `browser.mjs` loads it as `PLAYWRIGHT_MCP_EXTENSION_TOKEN`; without it, attaching hangs on the extension's connect page.

Attach with `node ~/.agents/skills/learn/scripts/browser.mjs learn-<workflow> start <start-url>`; it falls back to Playwright's own window, signed in once through a saved profile, when the extension is missing.

**The Playwright tab group.** Attached, Playwright sees only the tabs in its own Chrome tab group. Links opened from a tab in the group (including ⌘-click) open inside it and are recorded. A tab opened with ⌘T or from a bookmark lands outside: the person drags it into the *Playwright* group, and recording picks it up from the page it is on (what happened in it before the drag is not recorded). Tell the person: "Work in the tabs inside the *Playwright* group. If you open a new tab, drag it into the group first." You can also open a tab there with `pw tab-new <url>`.

**Finding the trace.** `tracing-stop` prints a relative `traces/trace-<id>.network`. Attached sessions write it under the system temp folder: `dirname "$(ls -t "$TMPDIR"/playwright-artifacts-*/trace-<id>.network | head -1)"` is the folder to summarise. Own-window sessions write it to `.playwright-cli/traces/`.

## Two-sample recording & session capture

Record two runs with distinct inputs (`example1` and `example2`) into separate trace folders whenever the task takes parameters, then run:

```bash
node ~/.agents/skills/learn/scripts/diff-samples.mjs <trace-dir-1> <trace-dir-2>
```

Use `trace-summary.mjs <trace-dir>` when inspecting individual redacted requests.

- **`personal` mode:** After signing in during recording, capture the domain's `storageState` into the `0600` per-domain vault:
  ```bash
  node ~/.agents/skills/learn/scripts/browser.mjs learn-<workflow> save-session <origin>
  ```
- **`client-zero-storage` mode:** Never run `save-session` or touch `~/.learn-skill/sessions/`. Mark every human-only pause gate (`login`, `otp`, `authorize`) in the recorded step list.

## Person mode ("watch me")

1. Attach, then `pw tracing-start` and `pw recording-start`.
2. Tell the person: "Go ahead in the *Playwright* tab group in Chrome. Say *done* here when you've finished." Wait for *done*.
3. `pw recording-stop` prints their actions as Playwright code: save it as `actions.js`. It is the step list. People retry, misclick and fix typos: keep the actions that moved the task forward and the last value of each field.
4. `pw tracing-stop`, then find the trace folder as above.

What they typed (names, phone numbers, emails) is in `actions.js` and the trace. Use it to find the inputs; repeat a typed value back only when they need to confirm it.

## Agent mode ("do X and remember how")

1. Attach, then `pw tracing-start`.
2. `pw recording-start`, then do the task with `pw snapshot`, `pw click`, `pw fill`, `pw goto`, `pw select`, `pw press`. Keep a note of what each action was for.
3. Before any click that saves, sends, pays or deletes, ask the person.
4. `pw recording-stop` prints the actions as Playwright code with stable locators: save it as `actions.js`, the step list and the source of every click fallback. Element refs such as `e12` change between visits; use the printed code instead.
5. `pw tracing-stop`.

## Replay mode ("save what you just did")

The earlier session's transcript has the browser steps without network detail, so replay them under a trace.

1. Find the transcript (Claude Code: `~/.claude/projects/<slug>/<session-id>.jsonl`; Pi: `~/.pi/agent/sessions/`). With no session named, take the most recent one that used a browser.
2. Pull its browser steps and run Agent mode, repeating those steps with the same inputs. Skip steps that only read the page for the model unless they decided something.
