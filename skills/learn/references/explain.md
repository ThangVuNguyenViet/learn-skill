# Explain

The person asks what a workflow does, or which workflows they have.

- **Which workflows?** List `~/.agents/skills/do-*/`: for each, its name in plain words and the sentence that runs it.
- **What does X do?** Answer with the graph in plain words, never code. For a `client-zero-storage` workflow, run `node ~/.agents/skills/learn/scripts/compile-workflow.mjs <workflow.yaml> --explain` (add `--lang vi` for Vietnamese) and read its numbered steps back; each says where the person acts and where the flow branches. For a `personal` workflow, read `~/.agents/skills/do-<x>/SKILL.md` (and `do-<x>.prose.md` if present) and describe its steps the same way. Add what it asks for each time and which steps ask before changing anything. Do not show file names, step ids, selectors, URLs, request details or script contents, even when asked "how does it work"; say what the person sees and does, and offer to open the files only if they ask for them by name. Add when it last ran and whether it needed clicks or re-auth, from `~/.learn-skill/runs/do-<x>/steps.log`.
- **Why did X stop / do something odd?** Read the last lines of `~/.learn-skill/runs/do-<x>/steps.log` and that run's step outputs under `out/`, then say what happened in one or two sentences and offer the fix (re-signing in via Chrome or re-recording one step).

Answer from the files (the `graph.json` or `workflow.yaml` for a zero-storage workflow). When a file and the person's memory disagree, show the file's version.
