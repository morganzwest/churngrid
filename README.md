<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/churngrid-on-dark.svg">
  <img src="docs/brand/churngrid-on-light.svg" alt="ChurnGrid" height="56">
</picture>

### See which clients may leave, while there is time to act

ChurnGrid learns from the clients you have lost, scores the ones you have, and shows the reasons behind every score.

[What it does](#what-it-does) · [How it works](#how-it-works) · [Try it](#try-it) · [Documentation](#documentation) · [Licence](#licence)

![Status: early preview](https://img.shields.io/badge/status-early_preview-00678A?style=flat-square&labelColor=16181D)
![Licence: source-available](https://img.shields.io/badge/licence-source--available-00678A?style=flat-square&labelColor=16181D)
![TypeScript: strict](https://img.shields.io/badge/TypeScript-strict-00678A?style=flat-square&labelColor=16181D)
![Python 3.13](https://img.shields.io/badge/Python-3.13-00678A?style=flat-square&labelColor=16181D)
![Postgres 18](https://img.shields.io/badge/Postgres-18-00678A?style=flat-square&labelColor=16181D)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img src="docs/images/overview-light.png" alt="The overview. Four clients are at high risk. A grid has one square for each of 460 clients, and a list says who to contact first, why, and how much is at risk.">
</picture>

> [!NOTE]
> **Early preview.** ChurnGrid works from end to end, but has only been tried on made-up companies, and nobody from
> outside has reviewed its security. Try it before you depend on it. Every company and person in the pictures is made up.

## Why

A business that earns a monthly fee from each client usually finds out that one is leaving when they give notice. The
signs were there for months: slower replies, more reopened tickets, a contract close to its end. They were just spread
over several systems.

ChurnGrid brings them together and answers three questions: **who may leave, why, and who to contact first.**

## What it does

- **Reads the records you already have.** Clients, contracts, invoices and tickets, joined by ID or by names you approve.
- **Shows its reasons.** Every score is split into the facts that raised or lowered it, and they add up.
- **Ranks by money, not only by chance.** The likeliest client to leave is not always the one to call first.
- **Is tested before it is used.** Each version is tried on months it had not seen. One no better than guessing cannot go live.
- **Follows through.** Plan an action, see whether contact helped, and see what the next six months may bring in.
- **Leaves decisions to people.** It never contacts a client by itself.
- **Runs on your own server.** With roles, two-step sign-in, single sign-on and an audit trail that shows tampering.

## What it looks like

| Why a client scored 13% | How good a version is |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/reasons-dark.png"><img src="docs/images/reasons-light.png" alt="The reasons behind one score, each with the points it adds or takes away"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/test-dark.png"><img src="docs/images/test-light.png" alt="The test of a version: of its riskiest tenth 30 of 274 really left, against 8 by chance"></picture> |
| **What revenue to expect** | **What your columns mean** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/forecast-dark.png"><img src="docs/images/forecast-light.png" alt="The revenue forecast for six months, with its likely range"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/data-map-dark.png"><img src="docs/images/data-map-light.png" alt="The data map, which says what each column means and how the tables join"></picture> |

## How it works

```mermaid
flowchart LR
  S["Your records<br>files · databases · CRM · invoices"] --> R["Reader<br>opens files, shut in"]
  R --> P["Facts about each client,<br>as known on a given day"]
  P --> T["Engine<br>trains three methods<br>and tests on later months"]
  T --> A{"A person<br>puts it live"}
  A --> C["Scores with reasons"]
  C --> W["Console · API · webhooks<br>HubSpot · email · PDF"]
  C --> M["Compared with what<br>really happened"]
  M --> T
```

| Part | Built with |
|---|---|
| **Console and API** | TypeScript, Next.js, React, Hono |
| **Engine** | Python, Polars, XGBoost, exact Shapley values for the reasons |
| **Data** | PostgreSQL with row-level security, encrypted S3-compatible storage |
| **Security** | Each part in its own network, one guarded way out, sealed credentials, a hash-chained audit trail |

**Works with** CSV, Excel, JSON and Parquet files, PostgreSQL, MySQL, MariaDB, SQL Server, S3 buckets, HubSpot, Google
Sheets, Xero, QuickBooks, Sage and Companies House, and with your own systems through a public API and signed webhooks.
The outside services have been tried with stand-ins, not yet with real accounts. [What was tried with
what](churngrid-app/README.md#what-it-can-connect-to).

## Try it

**In a minute, with nothing to install:** download `churngrid-prototype.zip` from the
[latest release](https://github.com/morganzwest/churngrid/releases/latest), unpack it and open `index.html`. It is the
clickable prototype, with every screen and simpler models that train in your browser.

**The real product, with a made-up firm.** You need Node.js 24, pnpm 12, Python 3.13 and Docker.

```sh
git clone https://github.com/morganzwest/churngrid.git && cd churngrid/churngrid-app
pnpm install
pnpm sample                                                  # the files of a made-up firm
pnpm --filter @churngrid/console exec playwright install chromium
pnpm try full                                                # about five minutes
```

Open http://localhost:53000. The terminal says who to sign in as. Everything is gone when it stops.

**On your own server**, for real use: a Linux machine with Docker and about 16 GB of memory. In `churngrid-app`,
`./churngrid install` asks two questions and does the rest. [Running ChurnGrid](churngrid-app/docs/RUNNING.md) covers
backups, updates and what to do when something goes wrong.

## Documentation

| Guide | What is inside |
|---|---|
| [Trying ChurnGrid](churngrid-app/docs/TRYING.md) | A walk through the product with a made-up firm |
| [The guide](churngrid-app/docs/GUIDE.md) | Using it, whatever your role |
| [How it works](churngrid-app/docs/HOW-IT-WORKS.md) | How a chance is made, and how far to trust it |
| [Running ChurnGrid](churngrid-app/docs/RUNNING.md) | Install, update, back up and restore |
| [Security](SECURITY.md) and [threat model](churngrid-app/docs/THREAT_MODEL.md) | What protects the data, and the test behind each claim |
| [Build plan](churngrid-plan/BUILD_PLAN.md) | The full specification, and the reasons for the big choices |
| [Progress](churngrid-app/docs/PROGRESS.md) | What is done, what is not, and known limits |

| Folder | What it holds |
|---|---|
| [`churngrid-app`](churngrid-app) | The console, the API, the connectors and everything that touches your data |
| [`churngrid-engine`](churngrid-engine) | The part that learns, scores and explains |
| [`churngrid-plan`](churngrid-plan) | The build plan, the clickable prototype and the design style |

## Licence

ChurnGrid is **source-available**, not open source. The full terms are in [LICENSE](LICENSE).

| You want to | Allowed? |
|---|---|
| Run it inside your own company, with every feature, for free | ✅ Yes |
| Change it for your own use | ✅ Yes |
| Charge a client to install, configure or support it on the client's own server | ✅ Yes |
| Host it for clients, or offer it as a service | 💬 With a commercial licence |
| Sell it, or remove or replace the ChurnGrid name and logo | ❌ Not without written agreement |

See also [the name and logo](TRADEMARK.md), [contributing](churngrid-app/CONTRIBUTING.md) and
[reporting a security problem](SECURITY.md).

Copyright © 2026 Morgan West.
