# Domain Docs

How to use this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root, once it exists.
- **`docs/design-decisions.md`**: this repo's decision log, with one numbered section per decision. Read the sections that touch the area you're about to work in.

If `CONTEXT.md` doesn't exist yet, proceed without it, and don't write it on your own: its content (what the product is, and its definition of done) comes from an interview with the owner.

## Recording decisions

Record a new decision as the next numbered section of `docs/design-decisions.md`, in the shape of the existing sections. There is no `docs/adr/` folder.

## File structure

Single-context repo:

```
/
├── CONTEXT.md
├── docs/design-decisions.md   ← decision log, one numbered section per decision
├── app/
├── components/
└── lib/
```

## Use the glossary's vocabulary

When your output names a domain concept (in a ticket title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (flag it to the owner).

## Flag decision conflicts

If your output contradicts an existing decision, surface it explicitly rather than silently overriding:

> _Contradicts design-decisions § 9 (OIDC trust pinned to GitHub's immutable subject claim), but worth reopening because…_
