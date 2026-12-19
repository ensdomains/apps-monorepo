# Manager verification map

This directory is the map of the Manager web app (`apps/manager`) for verifying its user-facing behavior: routes, stable handles, expected behavior, known defects and what proof looks like. Read this index, then the feature file your change touches, and write your own drive script from it. No feature file points at a ready-made script; there is none.

In every feature file, `$VM` stands for the CLI path, relative to the repository root:

```
VM=.agents/skills/verify-manager/scripts/verify-manager
```

## Baseline preconditions

- Launch with `$VM launch`. It prints an instance id and a URL of the form `http://127.0.0.1:<port>` with a port in 26550 to 26599.
- Run `$VM doctor --instance <id>` and require `DOCTOR PASS`.
- Drive only an instance that this verification run started. Name the instance with `--instance <id>` on `drive` and `stop`.
- The app runs in development mode against Sepolia and needs outbound HTTPS to read chain state.
- The analytics banner is hidden by default (cookie `ens_analytics_consent=0`). Pass `--consent pending` to test the banner.
- Wallet recipes need a connected test wallet on a private Sepolia fork with bundler, paymaster and orchestrator services. The skill provides no such stack. A wallet recipe reports `blocked: needs the private chain stack` and never counts as verified.

## Driving conventions

- Run every browser action through a drive script you wrote for the change you are checking, kept in `.verify/manager/scripts/` or a temporary folder, never in the skill folder: `$VM drive <path to your script.mjs> --instance <id> --label <feature-id>`. The contract (what the script receives and what makes a run pass) is in `SKILL.md` under Drive.
- Prefer ARIA roles and accessible names, then placeholders, then `href` paths, over CSS selectors or DOM position.
- Call `await hydrated(locator)` before typing into any input.
- Use `step(name, fn, { soft: true })` for a check whose failure should not end the script.
- Use a fresh unregistered label such as `verifymgr<epoch ms>` for any name that must be available. Use `vitalik.eth` as a name that is registered on Sepolia, and `/debug.example` as a rendering fixture (development servers only, no chain read).
- Wait for a result element, never a fixed sleep. The landing search debounces input by 500 ms.
- Start every recipe from a fresh page load of its entry URL.

## Proof and skip reporting

- Every drive writes a run folder in `.verify/manager/runs/`. UI proof is `report.json` with `"verdict": "pass"`, the step screenshots, `final.png`, `final.aria.yml`, `video.webm` and the copy of your script, `script.mjs`. A `video.gif` beside the video is for a pull request; it is not part of the verdict.
- Record the feature id and entry point in `--label` and in the report you give.
- Report an unreachable path with the attempted command and the unmet precondition.
- Report a skipped entry point as skipped, never as verified through a different path.
- Run folders stay in place; cleanup deletes nothing in `.verify/`.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with Playwright` starts with `Preconditions:` and uses labeled bullets that pair each user action with the Playwright call that reaches it (for use in your own script) and its observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Landing and name search](./landing-search.md) covers the landing search, its results and the header search at both widths.
- [A name's profile page](./profile.md) covers name profiles, address profiles, the `/p/` redirect and the rendering fixtures.
- [Registration](./registration.md) covers the registration page for a visitor, its redirects and refusals, and the blocked wallet flow.
- [Renewal](./renewal.md) covers the renewal pages, their refusals and the blocked wallet flow.
- [My names (dashboard) and primary name](./dashboard.md) covers the dashboard redirect for a visitor and the blocked wallet recipes.
