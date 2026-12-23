# learn

Show your AI agent a browser task once, and it can do it again whenever you ask.

Two skills:

| Skill | For | Needs |
|---|---|---|
| **`/learn`** | Everyone. The agent works in the browser it already has: the one inside its app, or your Chrome. | Nothing to install |
| **`/learn-api`** | Tasks that must run fast or hundreds of times. It finds the site's own requests and calls them directly. | Node 20+, Chrome, the Playwright Extension |

Start with `/learn`. Move a task to `/learn-api` only when it is too slow.

## Install

```bash
npx skills add ThangVuNguyenViet/learn-skill -g -y
```

Or from a local clone (remove any copy installed the other way first):

```bash
mkdir -p ~/.agents/skills ~/.claude/skills ~/.pi/agent/skills
for s in learn learn-api; do
  ln -sfn "$(pwd)/skills/$s" ~/.agents/skills/$s
  ln -sfn ~/.agents/skills/$s ~/.claude/skills/$s
  ln -sfn ~/.agents/skills/$s ~/.pi/agent/skills/$s
done
```

## Use `/learn`

| Say | What happens |
|---|---|
| "watch me do this" | You do it in a tab the agent can see, one page at a time, and it writes down the steps |
| "do X and remember how" | The agent does it while you watch, then saves it |
| "save what you just did" | Turns the browser work in this chat into a skill |
| "combine my A and B" | One skill that runs both |
| "what does my X do" | Tells you in plain words |

You see the steps before anything is saved. Each saved skill is a short page of plain-word steps, so when a site moves a button the agent still finds it. It asks before anything that saves, sends, pays, posts or deletes, and you type your own passwords.

It needs an agent with a browser: the Claude desktop app, Claude in Chrome, or another agent with its own browser tools. Desktop apps outside the browser are not covered.

## Use `/learn-api`

Say "make my X faster" or "run this without a browser". It records the task's requests, compares two runs to find what changes, and saves a workflow that calls the site directly. When a site blocks that, it goes back to the page.

- [`api-anything`](https://github.com/goodnight000/api-anything) (a community catalog of public site requests, by one outside maintainer; pinned to 0.7.0) is checked first.
- Sign-ins it saves stay on your computer, one file per site and account, readable only by you, in `~/.learn-skill/sessions/`.
- Setup uses the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm). The skill walks you through it the first time.
- Signed requests, captchas and file pickers stay as clicks.

## Moving from version 2

The scripts moved from `learn` to `learn-api`. If you have workflows saved by version 2, point them there:

```bash
find ~/.agents/skills/do-* -type f \( -name '*.md' -o -name '*.mjs' \) \
  -exec sed -i.bak 's#/learn/\(scripts\|references\)/#/learn-api/\1/#g' {} \; -exec rm {}.bak \;
```

## Tests

`npm test` covers the scripts of `learn-api`: running steps, saved sign-ins, trace reading and redaction, and packaging.
