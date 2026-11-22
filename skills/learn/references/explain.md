# Explain

The person asks what a workflow does, or which workflows they have.

- **Which workflows?** List `~/.agents/skills/do-*/`: for each, its name in plain words and the sentence that runs it.
- **What does X do?** Read `~/.agents/skills/do-<x>/SKILL.md` (and `do-<x>.prose.md` if present) and show the graph and step table, plus what it asks for each time and which steps ask before changing anything. Add when it last ran and whether it needed clicks or re-auth, from `~/.learn-skill/runs/do-<x>/steps.log`.
- **Why did X stop / do something odd?** Read the last lines of `~/.learn-skill/runs/do-<x>/steps.log` and that run's step outputs under `out/`, then say what happened in one or two sentences and offer the fix (re-signing in via Chrome or re-recording one step).

Answer from the files. When a file and the person's memory disagree, show the file's version.
