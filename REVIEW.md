# Code Review Guidelines

## Primary sources

- **`.greptile/config.json`** — structured atomic rules with id, scope,
  and severity. Greptile's native rule engine reads this.
- **`.greptile/rules.md`** — prose context: severity behaviour, what to
  skip, exemplar files.

Start with these two files. They are the source of truth for what gets
flagged in PR review.

## Reference sources

- **The engineering styleguide** (`standards/engineering/` in the ENS
  Labs wiki) — the full coding standards with rationale. Consult only
  when a rule in `.greptile/config.json` doesn't fit, or for broader
  context. `STYLEGUIDE.md` holds what is specific to this repository.
- **`CLAUDE.md`** files — project and package-level instructions,
  including `packages/transaction-manager/CLAUDE.md` for neverthrow +
  XState patterns inside that package.

## Regressions first

Review every PR for regressions before style. Follow "Regression review
comes first" in `.greptile/rules.md`: read edited or deleted tests
against `main`, follow shared changes to their callers, question removed
guards, and flag changes the PR title does not explain.

## Severity mapping

`config.json` rule severities map to the tiers of the engineering
styleguide (`standards/engineering/core.md` in the ENS Labs wiki):

- **`high`** ≡ Must — always flag.
- **`medium`** ≡ Default — flag unless justified by an
  inline code comment.
- **`low`** ≡ Guideline — flag only when repeated or when
  it significantly hurts readability.

## Documented exceptions

The engineering styleguide (same page) allows a Default or Guideline
rule to be broken when a code comment at that site gives a reason only
that site has. A Must is broken only when a comment at that site names
the specific check, type or state transition that makes it safe, and the
reviewer accepts it. Before flagging a violation, check for such a
comment on or near the line. If a Default or Guideline violation has
one, do not flag it; flag a Must violation unless its comment meets
those terms.

## Comment style

- Reference the rule `id` from `config.json` (e.g. `no-effect-data-fetching`).
- Include a brief code suggestion showing the correct pattern.
- Never post praise or positive observations as inline comments —
  positive observations belong only in the PR summary.
- Be concise and actionable.

## What to skip

See "What to skip entirely" in `.greptile/rules.md`.

## Monorepo awareness

- Changes should stay within the relevant `apps/*` directory unless the
  change genuinely requires shared code.
- Shared code under `packages/` should be justified.
- Check package-specific `CLAUDE.md` files for additional context
  (notably `packages/transaction-manager/CLAUDE.md`).
