# Project guide for agents

The public website for the OpenPredicate specification. The spec itself lives in
[OpenPredicate/open-predicate](https://github.com/OpenPredicate/open-predicate); this repo renders
it, generates reference pages from its schema, and serves the schema at its own `$id`. Read
[`README.md`](./README.md) for how the build works and why.

## Stack

- Plain static HTML rendered by `build.mjs` into `dist/`. No framework, no client-side routing.
  The only shipped scripts are `static/site.js` and the playground.
- Node ES modules; tests are `node:test`. `test.mjs` checks the built output,
  `test-layout.mjs` measures it in a real Chrome over the DevTools Protocol.
- Prettier + ESLint (`@eslint/js`). Node version is pinned in `.nvmrc` to match Netlify's
  `NODE_VERSION` in `netlify.toml`; npm is the package manager.
- Deployed by Netlify from `main`; pull requests get a preview.

## Commands

| Task                                        | Command                                         |
| ------------------------------------------- | ----------------------------------------------- |
| Build and serve                             | `npm start` (http://localhost:4173)             |
| All checks (run before saying you are done) | `npm run check`                                 |
| Build and test the output                   | `npm test`                                      |
| Layout and contrast in a browser            | `npm run test:layout` (needs Chrome)            |
| Lint / format                               | `npm run lint` / `npm run format`               |
| Pull in a spec release                      | `npm run sync -- v0.6.2`, then `npm test`       |
| Build against a local spec checkout         | `node sync.mjs --from ../open-predicate`        |

## How to work in this repo

1. **Plan first** for anything bigger than a small fix: list the files you will touch and the
   tests you will add, and get the plan approved.
2. **One task, one branch, one PR.** Branch names: `feat/…`, `fix/…`, `chore/…`. Never commit
   straight to `main`. Work comes from GitHub issues labelled `task`.
3. **Tests come with the change.** New behaviour gets a test; a bug fix gets a test that failed
   before the fix. Every assertion in `test-layout.mjs` stands for a bug that shipped once —
   keep it that way.
4. **Verify visible changes in a browser** with `npm start`, at phone width and in dark mode.
5. **Keep changes small.** If a task grows past ~400 changed lines, stop and propose splitting it.

## Keeping up with the specification

The site must never say something the specification does not.

- `content/SPEC.md`, `CHANGELOG.md`, `COMPARISON.md`, `content/*.json` and `static/schema/` are
  **vendored** by `sync.mjs`. Never edit them by hand (the guard hook blocks it); change them
  upstream and sync.
- `lib/home.mjs`, `lib/guide.mjs` and `lib/problems.mjs` are **written by hand** and are the part
  that can fall behind. Tests fail when a § they cite no longer exists, and when the problem pages
  differ from the error conditions in SPEC.md §8.
- A spec release reaches the site as a PR from `sync-spec.yml` (daily, or immediately when the
  spec's release workflow dispatches it). A human merges it.
- **Paired branches.** The spec repo's CI builds this site against every spec PR, using the
  branch of this repo with the *same name* if one exists, else `main`. When a spec change needs
  a site change (a new error condition needs a new problem page), push a branch here with the
  spec PR's branch name, make the site work with both the old and the new spec, and merge it
  first.

## Definition of done

- `npm run check` passes, and `npm run test:layout` if markup or CSS changed
- New or changed behaviour is covered by tests
- Visible changes were checked in a browser
- The PR description says what changed, why, and how it was verified (use the PR template)

## Boundaries

- Do not edit vendored files under `content/` or `static/schema/` by hand.
- Never remove or rewrite a published `static/schema/vX.Y.Z/` file: its URL is an immutable `$id`.
- Do not add a runtime CDN, third-party script or network access to the build.
- Do not force-push, push to `main`, or skip hooks (`--no-verify`).
- Do not change CI, `.claude/` settings or this file unless the task is about them.
