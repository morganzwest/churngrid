# ChurnGrid app

ChurnGrid tells a business with recurring revenue which clients are likely to leave, why, and what they are worth.

This is the app half. It has no licence yet, so all rights are reserved, and it is not finished: see [docs/PROGRESS.md](docs/PROGRESS.md).

To install it on a machine of your own, follow [docs/RUNNING.md](docs/RUNNING.md). The rest of this page is for whoever works on it.

## Starting

You need Node 24, pnpm 12, Python 3.13 and Docker, and the `churngrid-engine` repository in a folder beside this one. Everything else installs inside the two folders.

```bash
pnpm install
pnpm --filter @churngrid/console exec playwright install chromium-headless-shell   # once, for the browser tests
pnpm check          # every check
pnpm dev:up         # local database, storage and traces, with made-up data only
pnpm db:migrate     # makes the roles and tables
```

To look at it, run `pnpm try` and open `http://localhost:53000`. It uses a throwaway database and shows the emails it would have sent. [docs/TRYING.md](docs/TRYING.md) goes through everything that works, with the records of a made-up firm.

The tests need a few small servers in Docker: a database, object storage and a key service. They start when a test first asks for them, are shared by every test, use less than 750 MB together, and go away about a minute after the last one. Several checkouts on one computer take turns with them. The tests of MySQL and MariaDB start one of each, with up to 1 GB more between them. SQL Server needs 2 GB, so its tests are left out and run with `pnpm check:sqlserver`. That downloads its image and accepts Microsoft's licence for development and tests.

| Local service       | Address                                 |
| ------------------- | --------------------------------------- |
| PostgreSQL          | `127.0.0.1:55432`, database `churngrid` |
| Object storage (S3) | `http://127.0.0.1:58333`                |
| Traces              | `http://127.0.0.1:56686`                |

## What is here

| Package                  | Does                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `packages/contract`      | Words, permissions, errors, audit types and the messages an engine must speak. Python classes are generated from it |
| `packages/db`            | Migrations, roles and `withTenant`, the only way to reach tenant data                                               |
| `packages/ledger`        | The audit chain: add, check, and anchor outside the database                                                        |
| `packages/vault`         | Seals credentials, with a key for each organisation that is wrapped by your own key service                         |
| `packages/storage`       | Encrypted files in object storage, and locked audit anchors                                                         |
| `packages/tokens`        | Short passes between the app's own programs                                                                         |
| `packages/egress`        | The guard, the only way out to the internet, and the client that goes through it                                    |
| `packages/queue`         | Jobs that survive a crash, with a fair share for each organisation                                                  |
| `packages/keys`          | API keys: make, replace and revoke them, and let a request in                                                       |
| `packages/webhooks`      | Signed calls to other systems when something happens, tried again for a day                                         |
| `packages/hubspot`       | A workspace's connection to HubSpot: its tokens, and which record answers which question                            |
| `packages/notifications` | Tells people what they can do something about, in the console and by email                                          |
| `packages/settings`      | Questions, and the data maps and recipes that belong to them: versions, drafts and how two of them differ           |
| `packages/maps`          | What the columns mean, and which rows of other tables belong to which record                                        |
| `packages/enrich`        | Asks Companies House and Jev for what a table does not say, and keeps the answers                                   |
| `packages/recipes`       | The steps that turn tables into facts, and what the engine is given to work them out                                |
| `packages/models`        | Checks the data, trains versions, and puts them live or back                                                        |
| `packages/scores`        | Scores everyone, and shows who to contact first and why                                                             |
| `packages/actions`       | What people will do about a score, and what came of it                                                              |
| `packages/watching`      | Looks ahead at the money and back at the scores, says whether contact helped, and when to train again               |
| `packages/health`        | Says what is wrong with the data, and which fix would help the scores most                                          |
| `packages/digest`        | Emails each account manager their own riskiest clients every week                                                   |
| `packages/ui`            | Every control on every screen, and the frame around them                                                            |
| `packages/auth`          | Accounts, passwords, second steps and sessions. The only package that can read who people are                       |
| `packages/mail`          | Sends plain-text email through your own mail server                                                                 |
| `apps/console`           | The website. `/components` shows every control, in development only                                                 |
| `apps/api`               | The API, the background worker, and the program that prepares a new version                                         |
| `apps/guard`             | The guard as a program                                                                                              |
| `apps/backup`            | Keeps the backups, tries them once a month, and puts one back                                                       |
| `packages/testing`       | Throwaway servers and made-up tenants for tests, and a made-up firm with three years of records                     |
| `python/contract`        | The generated Python classes                                                                                        |
| `packages/sources`       | Where data comes from: uploads, copies, and reading one record out of a copy                                        |
| `python/service`         | What the reader and the engine share: tokens, encrypted files, and a limited process for each job                   |
| `python/reader`          | Opens files it cannot trust: CSV, TSV, JSON, XLSX and Parquet, each in a program that is shut in                    |
