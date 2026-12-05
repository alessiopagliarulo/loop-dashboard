# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

`.scratch/` is gitignored on purpose: this repo is public, so tickets stay on this machine and are
never committed.

This is the tracker for work on the dashboard itself. The loop's `proposal` / `approved` GitHub
issues belong to the target projects the loop runs on (see `config/projects.json`), not to this repo.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the status strings)
- Blocking is a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every ticket it lists is `Status: done`; work blockers first
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## Filing a ticket

Create a new file at the next free number under `.scratch/<feature-slug>/issues/`, creating the directory if needed.

## Picking up a ticket

Read the file at the referenced path. The owner will normally pass the path or the ticket number directly.
