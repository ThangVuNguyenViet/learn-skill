# Compose

A composed workflow `do-c` reuses existing workflows `do-a` and `do-b` by calling their `scripts/step-*.mjs` files directly in place from `do-c/SKILL.md`.

A workflow with no `scripts/` folder was saved by `learn` and has only plain-word steps. Name it in `do-c/SKILL.md` and follow its steps in the browser, or make a fast version of it first.

## Building `do-c`

1. Read `do-a/SKILL.md` and `do-b/SKILL.md`. Their Parameters and Returns define the joins: `do-c` passes `do-a`'s outputs into `do-b`'s inputs.
2. Reference `do-a`'s and `do-b`'s `scripts/step-*.mjs` paths directly in `do-c/SKILL.md` (shared in place, never copied).
3. Add `do-c`'s own steps, draw the Mermaid graph grouping `do-a` and `do-b` in labelled subgraphs, and run the retro and verification as for a new workflow.

## Keeping `do-c` current

Before recompiling any workflow, find every workflow that builds on it:

```bash
grep -l "do-<workflow>/scripts/" ~/.agents/skills/do-*/SKILL.md | grep -v "/do-<workflow>/"
```

After recompiling, update each dependent workflow's `SKILL.md` to match the new step contract, rerun its verification, and tell the person which workflows were updated.

## Suggesting a compose

When a new recording repeats the steps of an existing workflow, offer: "The first part of this is your *daily report*. Want me to reuse it?"
