# Working on ChurnGrid

You may change ChurnGrid for your own use under [the licence](../LICENSE). To suggest a change for everybody, open an issue first and say what it is for.

## Read first

- [CLAUDE.md](CLAUDE.md) has the rules that are easy to break and every command. It is written for people and for coding agents alike.
- [The build plan](../churngrid-plan/BUILD_PLAN.md) says what ChurnGrid should do and why. Numbers such as FR-60, SEC-20 and T5.2 in the code and in these pages are from it.
- [docs/PROGRESS.md](docs/PROGRESS.md) says how far each task is.
- [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) has the parts of the system on one picture.

## Starting

You need Node 24, pnpm 12, Python 3.13 (on Debian and Ubuntu `python3-venv` too) and Docker. Everything else installs inside the folders. Give the commands in `churngrid-app`.

```bash
pnpm install
node scripts/uv.mjs --version   # once: gets uv, the package manager for Python, if you have none
pnpm --filter @churngrid/console exec playwright install chromium-headless-shell   # once, for the browser tests
pnpm check:fast     # what needs no Docker, in about a minute and a half
pnpm check          # every check, in about fifteen minutes
pnpm try            # the whole product on a throwaway database, at http://localhost:53000
```

The tests need a few small servers in Docker: a database, object storage and a key service. They start when a test first asks for them, are shared by every test, use less than 750 MB together, and go away about a minute after the last one. Their images are downloaded once, before the first test, which can take some minutes. Several checkouts on one computer take turns with them. The tests of MySQL and MariaDB start one of each, with up to 1 GB more between them. SQL Server needs 2 GB, so its tests are left out and run with `pnpm check:sqlserver`. That downloads its image and accepts Microsoft's licence for development and tests.

`pnpm dev:up` and then `pnpm db:migrate` start a local database, storage and traces that stay, with made-up data only. `pnpm dev:down` stops them.

| Local service       | Address                                 |
| ------------------- | --------------------------------------- |
| PostgreSQL          | `127.0.0.1:55432`, database `churngrid` |
| Object storage (S3) | `http://127.0.0.1:58333`                |
| Traces              | `http://127.0.0.1:56686`                |

## Before you hand in a change

- `pnpm check` passes. A change to a check needs `node scripts/check-the-checks.mjs` too, which plants faults and makes sure they are caught.
- A new way in, a new table or a new kind of secret has a test in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) if it touches one of the threats there.
- Links and commands in the pages are checked by `node scripts/pages.mjs`, which runs with every check.

GitHub runs the same checks on every pull request (`.github/workflows/check.yml`). One that has not ended after 15 minutes there is stopped and fails, and shows what it said until then. The long ones that start whole installations are started by hand there (`installation.yml`), before a release.

## New versions of what ChurnGrid uses

Dependabot proposes them every Monday ([`.github/dependabot.yml`](../.github/dependabot.yml)): npm and Python packages, images and GitHub Actions. Small updates of packages and actions come together, and each new major version by itself. Each image has a proposal of its own, also when only its digest is new. A version has to be three days old, as `minimumReleaseAge` in `pnpm-workspace.yaml` asks. Security fixes do not wait.

The maintainer looks at each proposal, and none is merged without the checks. Nobody presses GitHub's merge button, because the commits on `main` are the maintainer's own. To take one over, with its number for `123`:

```bash
git fetch origin main pull/123/head:proposal-123
git switch --create update-123 origin/main
git cherry-pick --no-commit origin/main..proposal-123
git commit   # as yourself, and not as Dependabot
```

Open a pull request from that branch. When every check has passed, `main` is moved forward to it (`git push origin update-123:main`). Dependabot closes its own proposal when it sees that `main` has the version.

- **An image** has to be the same in every file that names it, and a check fails if it is not. Dependabot changes the Dockerfiles and the compose files in separate proposals, and never `packages/testing/src/images.ts`. Put the new tag and digest in all of them by hand. `node scripts/digests.mjs` says where they differ.
- **A new major version of an image**, or a new minor one of Python, hides the fixes for the one in use, because Dependabot proposes only the newest tag. Take it over, or answer it at once with `@dependabot ignore this major version` (for Python `minor`). PostgreSQL needs its data moved first.
- **A security fix for an npm package that is not three days old** is refused by pnpm. Add that one version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, for example `some-package@1.2.3`, and take it out again later.
- **A Python package** can be in the lock files of several projects. If the proposal changes a `pyproject.toml`, the projects that use that one need `node scripts/uv.mjs lock --project <folder>` too.

Every Monday GitHub also looks for known faults in the packages on `main` (`known-faults.yml`), as `pnpm check` does. If that fails, somebody has to act, even when there is no proposal.

## What is here

| Package                  | Does                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `apps/api`               | The API, the background worker, and the program that prepares a new version                                         |
| `apps/backup`            | Keeps the backups, tries them once a month, and puts one back                                                       |
| `apps/console`           | The website. `/components` shows every control, in development only                                                 |
| `apps/guard`             | The guard as a program                                                                                              |
| `packages/actions`       | What people will do about a score, and what came of it                                                              |
| `packages/auth`          | Accounts, passwords, second steps and sessions. The only package that can read who people are                       |
| `packages/books`         | Reads sales invoices from Xero, QuickBooks Online and Sage Accounting                                               |
| `packages/contract`      | Words, permissions, errors, audit types and the messages an engine must speak. Python classes are generated from it |
| `packages/db`            | Migrations, roles and `withTenant`, the only way to reach tenant data                                               |
| `packages/digest`        | Emails each account manager their own riskiest clients every week                                                   |
| `packages/egress`        | The guard, the only way out to the internet, and the client that goes through it                                    |
| `packages/enrich`        | Asks Companies House and Jev for what a table does not say, and keeps the answers                                   |
| `packages/health`        | Says what is wrong with the data, and which fix would help the scores most                                          |
| `packages/hubspot`       | A workspace's connection to HubSpot: its tokens, and which record answers which question                            |
| `packages/keys`          | API keys: make, replace and revoke them, and let a request in                                                       |
| `packages/ledger`        | The audit chain: add, check, and anchor outside the database                                                        |
| `packages/mail`          | Sends plain-text email through your own mail server                                                                 |
| `packages/maps`          | What the columns mean, and which rows of other tables belong to which record                                        |
| `packages/models`        | Checks the data, trains versions, and puts them live or back                                                        |
| `packages/notifications` | Tells people what they can do something about, in the console and by email                                          |
| `packages/privacy`       | Finds everything held about one record, hands it over or erases it, and deletes what is too old                     |
| `packages/queue`         | Jobs that survive a crash, with a fair share for each organisation                                                  |
| `packages/recipes`       | The steps that turn tables into facts, and what the engine is given to work them out                                |
| `packages/reports`       | The monthly report: a page of answers, a page of detail, and the PDF                                                |
| `packages/scores`        | Scores everyone, and shows who to contact first and why                                                             |
| `packages/settings`      | Questions, and the data maps and recipes that belong to them: versions, drafts and how two of them differ           |
| `packages/sources`       | Where data comes from: uploads, copies, and reading one record out of a copy                                        |
| `packages/storage`       | Encrypted files in object storage, and locked audit anchors                                                         |
| `packages/testing`       | Throwaway servers and made-up tenants for tests, and a made-up firm with three years of records                     |
| `packages/tokens`        | Short passes between the app's own programs                                                                         |
| `packages/ui`            | Every control on every screen, and the frame around them                                                            |
| `packages/vault`         | Seals credentials, with a key for each organisation that is wrapped by your own key service                         |
| `packages/watching`      | Looks ahead at the money and back at the scores, says whether contact helped, and when to train again               |
| `packages/webhooks`      | Signed calls to other systems when something happens, tried again for a day                                         |
| `python/contract`        | The generated Python classes                                                                                        |
| `python/reader`          | Opens files it cannot trust: CSV, TSV, JSON, XLSX and Parquet, each in a program that is shut in                    |
| `python/service`         | What the reader and the engine share: tokens, encrypted files, and a limited process for each job                   |
