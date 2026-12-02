# Project context for Claude

The douropartners.pt site plus the team portal (Search CRM, Outreach, Investor CRM, Network, Budget, Claude connector). One codebase runs for several teams, each in its own Firebase project.

Keep this file short. It is edited by hand when a rule changes, not after every commit. Personal workflow preferences live in the owner's Claude memory, not here.

## Read first
@docs/DEVELOPER-GUIDE.md

## Map
| Folder | What it holds |
|---|---|
| `index.html`, `css/`, `js/`, `assets/` | Public site (Netlify) |
| `portal/` | Portal pages (`*.html`) and their modules (`*.js`); `portal/m/` is the mobile view |
| `functions/` | Cloud Functions: `outreach/`, `features/`, `access/`, `budget/`, `claude/`, `mobile/`, `usage/`; tests in `functions/test/` |
| `instances/<alias>/` | One team's settings; Douro's values live only here |
| `scripts/` | `build-instance`, `deploy`, `new-team`, `seed-instance` |
| `tests/portal/`, `tests/rules/` | Page logic lifted from the HTML; security rules checks |

## Rules that have bitten before
(In addition to the guide above; not repeated here.)
- **Strings in `portal/*.js`:** an apostrophe inside a single-quoted string breaks the whole module and no portal page loads. Use a typographic apostrophe (’) in user-facing text. `functions/test/portal_syntax.test.js` checks that every module parses.
- **Staging and production share one Firebase project.** A functions or rules deploy is live for real users at once. Name exactly the functions that changed: `node scripts/deploy.cjs douro --only functions --functions a,b --go --project douro-partners`. Deploy committed code only; the script refuses a dirty tree.
- **Several sessions share this repo and the `staging` branch.** Commit only the files of your change. Before a push, run `git log --oneline origin/staging..HEAD` and name every commit that will go out. Never use bare `git stash`.
- **Test sends and test writes** use a fictitious test company and the approved test addresses, never a real CRM company.
- **A new `functions/test/*.test.js`** must be added to the `test` script in `functions/package.json`, or `npm test` never runs it.

## Not Claude's to do
Merging or pushing to `main`, production releases (switch to On), and any functions or rules deploy: prepare the exact command and wait for the owner's go. Never change git credentials or config to make a push work.
