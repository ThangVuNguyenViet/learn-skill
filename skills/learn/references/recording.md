# Recording

`pw` below means `npx -y playwright@1.64.1 cli -s=<session> … 2>&1 | sed -E 's/token=[A-Za-z0-9_-]+/token=[redacted]/g'`: attached sessions print the extension's connection URL, token included. Use one session name per recording (`learn-<workflow>`), and run every command from a fresh scratchpad folder: the CLI writes `.playwright-cli/` (snapshots) into the current folder.

## Intake check (`personal` mode only)

Before launching Playwright recording in `personal` mode, query the shared catalog:

```bash
npx -y api-anything@0.7.0 search "<site or task>"
```

If matching operations cover the whole task, skip recording and compile them directly as Rung 0a steps. If they cover part of the task, blend them with recorded private steps in the same workflow. Skip this step in `--profile=client-zero-storage`.

## Setup

Once per computer. Run every command yourself; the person only does the steps marked for them.

1. `node --version` prints 20 or later. If not, ask the person to install Node from nodejs.org and walk them through it.
2. Install Playwright's Chrome channel if missing: `npx -y playwright@1.64.1 cli install-browser chrome`. (OpenProse is optional and only needed if a workflow explicitly uses `parallel` blocks.)
3. **Pick the Chrome profile.** Run `node ~/.agents/skills/learn/scripts/chrome-profiles.mjs`: it lists each Chrome profile (directory, name, whether the extension is installed). If the task belongs to a particular account (work vs personal), ask the person which profile in their words (the profile's name), never the directory. Remember the choice with `printf '%s' '<dir>' > ~/.learn-skill/chrome-profile`, or pass `--chrome-profile=<dir or name>` to `browser.mjs` for one session. With one extension-bearing profile it is picked automatically; with several and no choice `browser.mjs` exits `CHROME_PROFILE_REQUIRED` with the list. `browser.mjs` opens the connect page in that profile only, so the extension in the person's other profiles can stay enabled.
3b. The person adds **Playwright Extension** to the chosen Chrome profile (the main one if they have just one) from https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm. Walk them through it; you cannot install it for them. Check: `chrome-profiles.mjs` shows `extension: yes` for that profile.
4. The extension shows a connection token. Ask the person to paste it, then save it per profile with `mkdir -p ~/.learn-skill; umask 077; printf '%s' '<token>' > ~/.learn-skill/.extension-token.<dir with spaces as _>` (e.g. `.extension-token.Profile_1`; the single legacy `.extension-token` still works as a fallback) and repeat it nowhere. Each profile's extension has its own token. `browser.mjs` loads it as `PLAYWRIGHT_MCP_EXTENSION_TOKEN`; without it, attaching hangs on the extension's connect page.

Attach with `node ~/.agents/skills/learn/scripts/browser.mjs learn-<workflow> start <start-url>`; it falls back to Playwright's own window, signed in once through a saved profile, when the extension is missing.

**The Playwright tab group.** Attached, Playwright sees only the tabs in its own Chrome tab group. Links opened from a tab in the group (including ⌘-click) open inside it and are recorded. A tab opened with ⌘T or from a bookmark lands outside: the person drags it into the *Playwright* group, and recording picks it up from the page it is on (what happened in it before the drag is not recorded). Tell the person: "Work in the tabs inside the *Playwright* group. If you open a new tab, drag it into the group first." You can also open a tab there with `pw tab-new <url>`.

**Finding and isolating traces.** `tracing-stop` prints a relative `traces/trace-<id>.network`. Attached sessions write it under the system temp folder (`dirname "$(ls -t "$TMPDIR"/playwright-artifacts-*/trace-<id>.network | head -1)"`); own-window sessions write it to `.playwright-cli/traces/`. Because `trace-summary.mjs` reads every `.network` file in a directory, isolate each sample before recording the next: either run each sample from its own scratchpad folder (`scratch-1/`, `scratch-2/`), or move each sample's `trace-<id>.network` (and `resources/` if present) into separate `sample-1/` and `sample-2/` directories before running `diff-samples.mjs`.

## Two-sample recording & session capture

Record two runs with distinct inputs (`example1` and `example2`) into separate `sample-1/` and `sample-2/` trace folders whenever the task takes parameters, then run:

```bash
node ~/.agents/skills/learn/scripts/diff-samples.mjs <sample-1> <sample-2>
```

For parameterless tasks, record one sample and inspect it with `node ~/.agents/skills/learn/scripts/trace-summary.mjs <trace-dir>`.

- **`personal` mode:** After signing in during recording, capture the domain's `storageState` into the `0600` per-domain vault using a full origin URL with scheme (`https://...`):
  ```bash
  node ~/.agents/skills/learn/scripts/browser.mjs learn-<workflow> save-session https://seller.example.com
  ```
  `save-session` filters cookies and `localStorage` to that origin and preserves any existing `refreshRecipe`. If a workflow spans multiple authenticated origins, run `save-session` once per origin.
  To keep several logins for one site (two accounts), add `--account=<name>` to `save-session` and to `run-step.mjs`: each name gets its own vault, `<origin-slug>@<name>.json`, and no name means the site's default session. Other code can read one with `readVault(origin, { account })`; `listVaultAccounts(origin)` lists the names. `--chrome-profile=<dir or name>` picks which Chrome profile the recording attaches to.
- **`client-zero-storage` mode:** Never run `save-session` or touch `~/.learn-skill/sessions/`. Mark every human-only pause gate (`login`, `otp`, `legal-choice`, `authorize`) and every step that cannot be undone in the recorded step list, then write the list as `workflow.yaml` (see [workflow-yaml.md](workflow-yaml.md)) before any step code. Record only official keys (`appId`, `secret`, `serviceId`, `oauthCode`) as outputs; never record cookies, sessions or tokens. Title every step in plain Vietnamese and English; step labels end up on screen for end users.

## Person mode ("watch me")

1. Attach, then `pw tracing-start` and `pw recording-start`.
2. Tell the person: "Go ahead in the *Playwright* tab group in Chrome. Say *done* here when you've finished." Wait for *done*.
3. `pw recording-stop` prints their actions as Playwright code: save it as `actions.js`. It is the step list. People retry, misclick and fix typos: keep the actions that moved the task forward and the last value of each field.
4. `pw tracing-stop`, then isolate the trace folder as above.

What they typed (names, phone numbers, emails) is in `actions.js` and the trace. Use it to find the inputs; repeat a typed value back only when they need to confirm it.

## Agent mode ("do X and remember how")

1. Attach, then `pw tracing-start`.
2. `pw recording-start`, then do the task with `pw snapshot`, `pw click`, `pw fill`, `pw goto`, `pw select`, `pw press`. Keep a note of what each action was for.
3. Before any click that saves, sends, pays or deletes, ask the person.
4. `pw recording-stop` prints the actions as Playwright code with stable locators: save it as `actions.js`, the step list and the source of every click fallback. Element refs such as `e12` change between visits; use the printed code instead.
5. `pw tracing-stop`, then isolate the trace folder as above.

## Replay mode ("save what you just did")

The earlier session's transcript has the browser steps without network detail, so replay them under a trace.

1. Find the transcript (with no session named, take the most recent one that used a browser):
   - **Claude Code:** `~/.claude/projects/<slug>/<session-id>.jsonl` (`<slug>` replaces non-alphanumeric characters in the project path with `-`):
     ```bash
     jq -c 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use")
       | select((.name|test("Browser|claude-in-chrome")) or (.name=="Bash" and (.input.command|test("playwright|browser\\.mjs"))))
       | {name, input}' <transcript.jsonl>
     ```
   - **Pi:** `~/.pi/agent/sessions/--<path>--/<timestamp>_<session-id>.jsonl` (`<path>` strips the leading `/` and replaces `/`, `\`, `:` with `-`):
     ```bash
     jq -c 'select(.type=="message" and .message.role=="assistant") | .message.content[]? | select(.type=="toolCall")
       | select((.name|test("browser|playwright|chrome"; "i")) or (.name=="bash" and (.arguments.command|test("playwright|browser\\.mjs"))))
       | {name, arguments}' <transcript.jsonl>
     ```
2. Pull its browser steps and run Agent mode, repeating those steps with the same inputs. Skip steps that only read the page for the model (screenshots, page text) unless they decided something.
