# Triage statuses

Every ticket in `.scratch/` (see `issue-tracker.md`) carries one `Status:` line near the top, set to
one of these strings, e.g. `Status: ready-for-agent`.

| Status            | Meaning                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `needs-triage`    | Not evaluated yet                                                    |
| `needs-info`      | Waiting on the owner for more information                            |
| `ready-for-agent` | Fully specified; an agent can build it without asking anything       |
| `ready-for-human` | Needs the owner's hands: a browser login, a console step, a decision |
| `wontfix`         | Will not be done; say why under `## Comments`                        |
| `done`            | Built and seen working (see "Done means seen working" in `AGENTS.md`) |
