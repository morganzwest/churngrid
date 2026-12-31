# ChurnGrid

ChurnGrid tells a business with recurring revenue which clients are likely to leave, what in its own records points that way, and what those clients are worth.

It is for firms that earn a monthly fee from each client, such as IT support, maintenance, software or cleaning. You give it the records you already have: clients, contracts, invoices, support tickets. It learns from the clients who left before. Then, for every client you have now, it says:

- **How likely they are to leave** in the next 90 days.
- **What points that way**, as a list of facts from your own records, such as a contract that ends soon or replies that got slower.
- **Who to contact first**, by the chance and what they pay.
- **Whether contact helped**, once enough time has passed to tell.

It suggests, and a person decides. It never contacts a client by itself.

> **Not finished.** It has been tried on made-up companies only, never on the data of a real one, and nobody from outside has tested its security yet. [What is done and what is not](docs/PROGRESS.md) is written down.

There is no licence yet, so all rights are reserved.

## What it looks like

These are pictures of the prototype. **The companies and people in them are made up.** The product has the same pages, and says some things in other words.

**Overview: who to contact first.** Each square is one client. The darker it is, the likelier they are to leave.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/overview-dark.png">
  <img src="docs/pictures/overview-light.png" alt="Prototype with made-up companies. Nine clients are at high risk. A grid has one square for each client, and a list beside it says who to contact first, with the reason and the value at risk." width="820">
</picture>

**One client: why the chance is what it is.** Every fact adds or takes away points, and the points add up.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/reasons-dark.png">
  <img src="docs/pictures/reasons-light.png" alt="Prototype with made-up companies. One client has a 56% chance to leave. The largest reasons are 3.1 months to renewal and long hours spent on tickets. Beside them is what has changed since last month." width="820">
</picture>

**One version: how good it is.** Tested on months it had not seen, and compared with picking clients at random ("by chance").

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/test-dark.png">
  <img src="docs/pictures/test-light.png" alt="Prototype with made-up companies. The page of a version says how many of its riskiest tenth really left, beside how many would have by chance." width="820">
</picture>

## What it can answer

Three questions are ready to use: clients who may leave, accounts that may pay late, and deals that may be lost. You can also set up a question of your own, if your records say when something happened to some and not to others. ChurnGrid is in English, counts in pounds and keeps UK time.

You need the history of at least 100 clients, counting those who have left: 30 who left and 30 who did not. With fewer it says so and stops. Below 100 who left, it says "Low confidence".

## What it can connect to

|                                                              | Tried with                                                                              |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **Files**: CSV, TSV, JSON, Excel (`.xlsx`) and Parquet       | Made-up files, some of them messy and some built to do harm                             |
| **Databases**: PostgreSQL, MySQL, MariaDB and SQL Server     | Real servers on our own computer. None at a hosting provider                            |
| **Files in a bucket** that works like Amazon S3              | One real server on our own computer. Not Amazon itself                                  |
| **HubSpot**: companies, contacts, deals, tickets, workflows  | A stand-in of our own, never a real account ([what is left to try](docs/HUBSPOT.md))    |
| **Google Sheets**: one sheet that you choose at Google       | A stand-in of our own, never a real account ([what is left](docs/GOOGLE-SHEETS.md))     |
| **A link** that gives a CSV, such as a published sheet       | A stand-in of our own, never a link on the internet                                     |
| **Invoices** from Xero, QuickBooks Online, Sage Accounting   | Stand-ins of our own, never a real account ([what is left to try](docs/ACCOUNTING.md))  |
| **Companies House**: company age and overdue accounts        | A stand-in of our own, never the real service ([what is left](docs/COMPANIES-HOUSE.md)) |
| **Jev** by TypeSafe: answers questions about notes and calls | A stand-in of our own, never the real service ([what is left](docs/JEV.md))             |
| **Your own systems**, through an API and signed webhooks     | The API's own tests, and small programs in Python, JavaScript and `curl`                |
| **Company sign-on and staff lists** (SAML, OpenID, SCIM)     | A test provider and calls of our own. Not Entra ID or Okta                              |

## What it does not know, it says

- **Every version is tested on months it had not seen**, and compared with picking at random and with one simple rule.
- **A version that is no better than guessing cannot be used.**
- **It looks for facts that give the answer away**, such as a "reason for leaving" column, and will not learn from them.
- **What is not known stays unknown.** Blanks are not filled in, and the page says what was missing.
- **It says when it is too early or there is too little to tell.** This goes for a test, for a group of clients and for whether contact helped.
- **It checks itself afterwards**, with past chances beside what then happened.

[How it works](docs/HOW-IT-WORKS.md) explains each of these, with the test that shows it and the limits.

## Try it

**The quickest way** is the prototype, which needs no installation. It is in the repository `churngrid`, in a folder beside this one: open `prototype/index.html` in a browser. It holds made-up companies, and what you do stays in that browser.

**The product itself, with a made-up firm.** You need Node 24, pnpm 12, Python 3.13 (on Debian and Ubuntu `python3-venv` too) and Docker, which has to be running, and the repository `churngrid-engine` in a folder beside this one. The ports 53000 to 53002 have to be free. In this folder:

```bash
pnpm install
pnpm sample    # writes the files of a made-up firm into sample-data/
pnpm try       # after a minute or two, open http://localhost:53000
```

`pnpm try full` fills it first, which takes about three minutes more and needs `pnpm --filter @churngrid/console exec playwright install chromium` once. Then you sign in to a firm with two versions, scores, actions, a team and a report, and it says how.

[Trying ChurnGrid](docs/TRYING.md) goes through it step by step. The first start downloads what it needs, and says so. Everything is gone when it stops, so use it for looking only.

## Run it

[Running ChurnGrid](docs/RUNNING.md) installs it on a machine of your own, with backups and what to do when something goes wrong. On Linux, `./churngrid install` does it with two questions, and `./churngrid update` moves to a new release. That has been tried with a stand-in for Docker only. You need Docker, about 16 GB of memory and 50 GB of disk. There is no hosted service and there are no ready-made images.

## Read on

| You want to                                          | Read                                           |
| ---------------------------------------------------- | ---------------------------------------------- |
| Use it, whatever your role                           | [The guide](docs/GUIDE.md)                     |
| Know how a chance is made, and how far to trust it   | [How it works](docs/HOW-IT-WORKS.md)           |
| Know how your data is protected, or report a problem | [Security](SECURITY.md)                        |
| See each threat, and the test against it             | [Threat model](docs/THREAT_MODEL.md)           |
| Know how fast it is                                  | [Speed and failure](docs/SPEED.md)             |
| Review it from outside                               | [What an outside review needs](docs/REVIEW.md) |
| Work on it                                           | [Contributing](CONTRIBUTING.md)                |

ChurnGrid is three repositories in folders beside each other. This one, `churngrid-app`, has the website, the API and everything that touches your data. `churngrid-engine` learns and scores. `churngrid` has the plan and the prototype.
