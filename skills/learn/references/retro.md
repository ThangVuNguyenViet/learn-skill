# Retro

Read the run's primary evidence, list candidates by category, and rank by impact. Written for the person, in their words.

## Before saving

Show, then wait for approval:

1. **The graph.** Draw the steps as a picture (an inline visual where the app supports one; otherwise Mermaid, or for `client-zero-storage` the `--explain` output of `compile-workflow.mjs`). Use only plain-word labels: no file names, step ids or code. One box per step, coloured by how it will run: instant (Rungs 0a, 0b, 1, 2), AI check (3), clicks in Chrome (4). Mark steps that change data (or human pause gates in `client-zero-storage`).
2. **The step table.**

   | Step | Before | From now on |
   |---|---|---|
   | Open the report page and set the date | 6 clicks | Instant |
   | Spot campaigns that dropped | You read the numbers | Instant, same rule each time |
   | Explain each drop | You wrote it | A quick AI note |
   | Post the summary to the team page | 3 clicks | I ask you first, then post |

3. **What it will ask for each time.** The changing parameter slots detected by `diff-samples.mjs` or typed by the person, phrased as plain questions: "Which day?"
4. **What it can't speed up**, and why in one plain sentence: "The upload page needs you to pick the file, so I'll still open it."

Approval means the person said yes to the table; changes go back to compiling.

## After a run

Read this run's lines of `~/.learn-skill/runs/<the do- name>/steps.log` (written by `run-step.mjs`). Look for:

- **Promote**: an AI step (Rung 3) that returned the same answer for the same kind of input across runs → candidate for plain code (Rung 2).
- **Repair**: a step logged with `fallback: true`, `status: "AUTH_REQUIRED"`, or `ok: false` → the page or session changed; offer to re-record that step or refresh the sign-in.
- **Drop**: a step whose output nothing used.

Say at most one thing, only when there is one: "This step has given the same answer the last 5 times. Want me to make it instant?" Silence when there is nothing.
