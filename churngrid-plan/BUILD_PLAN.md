# ChurnGrid specification and build plan

ChurnGrid tells a business with recurring revenue which clients are likely to leave, why, and what they are worth, early enough to do something about it.

This document is both the specification (what ChurnGrid does and the rules it follows) and the plan for building it (in what order, in tasks small enough to review). It is a new start. The earlier ChurnGrid was read for ideas only, and no code, data or settings come from it.

| | |
|---|---|
| **Prototype** | In [`prototype/`](prototype/). Open `index.html` in a browser |
| **Status** | Built as an early preview. [`docs/PROGRESS.md`](../churngrid-app/docs/PROGRESS.md) says which tasks are done |
| **Agreement** | Names, screens, limits and rules here match the prototype. Section 4.3 lists every place where the product goes further |
| **Example figures** | Every company, person and number is made up |

**How to read it.** Sections 1 to 4 are for anyone. Sections 5 to 9 are the rules to build against. Sections 10 to 15 are for engineers. Sections 16 to 19 are the work itself.

1. [What ChurnGrid does for a business](#1-what-churngrid-does-for-a-business)
2. [Decisions](#2-decisions)
3. [Words we use](#3-words-we-use)
4. [Screens](#4-screens)
5. [People and access](#5-people-and-access)
6. [Bringing data in](#6-bringing-data-in)
7. [Map, recipe and dataset](#7-map-recipe-and-dataset)
8. [Models](#8-models)
9. [Scoring, reasons and action](#9-scoring-reasons-and-action)
10. [Versions, history and audit](#10-versions-history-and-audit)
11. [Architecture](#11-architecture)
12. [Data model](#12-data-model)
13. [API](#13-api)
14. [Security and threat model](#14-security-and-threat-model)
15. [Privacy, quality targets and running it](#15-privacy-quality-targets-and-running-it)
16. [Working method](#16-working-method)
17. [Reference implementations](#17-reference-implementations)
18. [Phases and tasks](#18-phases-and-tasks)
19. [Milestones, risks and release gate](#19-milestones-risks-and-release-gate)

---

## 1. What ChurnGrid does for a business

### 1.1 The outcome

A client who leaves usually shows signs first: tickets go quiet, invoices are paid later, a renewal comes closer with no conversation. The signs sit in different systems and nobody has time to read them for every client.

ChurnGrid reads them all, learns from the clients who left before, and gives an account manager a short list in order of money at risk, with the reason beside each name.

In the prototype's example company, looking at the riskiest tenth of clients finds 49 of the 116 cases where a client went on to leave. Picking a tenth at random would find about 12. The same amount of attention finds four times as many clients worth calling.

### 1.2 Who uses it

| Person | Wants | Spends time in |
|---|---|---|
| Account manager | To know who to call today, and what to say | Overview, Clients, Actions, the weekly digest |
| Analyst or operations lead | A model they can trust and explain | Sources, Data map, Data health, Recipe, Train, Versions |
| Owner or director | Proof that it works, what revenue to expect, and control over it | Overview, Did it work?, Revenue forecast, Versions, Audit trail |
| Board member | One clear page a month, without an account | The monthly report, as a PDF |
| Developer | A score inside another system | Developers, HubSpot |

### 1.3 The journey

1. Sign in with a second step.
2. Create or choose a workspace.
3. Say what you want to know.
4. Connect a source, or drop in a spreadsheet.
5. Confirm what the columns mean.
6. Confirm how the data is cleaned and what is worked out from it.
7. See whether the data is good enough. If it is not, see what is missing.
8. Train, and see how good the result is compared with guessing and with one simple rule.
9. Put a version live, with a written reason.
10. Score everyone, or one record at any time, on screen, by API or from a HubSpot workflow.
11. See why, and when it may happen. Act on it and record what happened.
12. See whether contact helped, what revenue to expect, and which data is worth fixing.
13. Send each manager their own list every week, and the board a report every month.
14. Be told when the model needs renewing. Compare, replace or go back.

### 1.4 What went wrong before, and the rule that prevents it

The earlier product looked very accurate because it was partly marking its own homework. These are the most important rules in the document.

| Fault | What it does | Rule now | Where |
|---|---|---|---|
| Facts included things only known after a client left | The model "predicts" what it has been told | Every fact is worked out as it stood on a reference date. Nothing dated on or after that date is used | FR-60 |
| Columns such as a cancellation reason were used | Near-perfect results that fail in real use | Leak checks stop training until the column is left out | FR-67 |
| Copies of rare rows were added before splitting | The same client sat in both training and test | No rows are copied or invented. Rare outcomes get more weight instead | FR-71 |
| The test mixed past and future | Results better than reality | Test on the latest months only, with a gap as long as the prediction window | FR-69 |
| Preparation was written twice, for training and for scoring | The live model saw different numbers from the ones it learned from | One versioned function prepares data for training, for everyone and for one record | FR-60 |
| Models were saved as pickle files | Opening one can run any code hidden inside it | Models are plain data (JSON), checked by fingerprint, never pickle | SEC-30 |

---

## 2. Decisions

### 2.1 Decision record

| # | Decision | Choice | Consequence |
|---|---|---|---|
| D1 | What it predicts | Leaving clients first, but any yes-or-no outcome | Nothing in the code may assume "client" or "leave". Words come from the question |
| D2 | Questions per workspace | Several. Each has its own data map, recipe, versions, live model and risk bands | Sources are shared by the workspace. Everything after them belongs to a question |
| D3 | How it is run | Hosted for many organisations, and possible to self-host | One set of container images. No dependency on one cloud |
| D4 | Data location | A set-up choice for each installation. No code assumes a provider or region | The hosted service picks a region before launch (O2) |
| D5 | Shape of the system | Next.js console and a small TypeScript API in front. A private Python engine behind for all data work | Strong libraries for people and tokens are in TypeScript. Python is used where its data tools are strongest. The engine has no public address |
| D6 | One contract | Shapes are defined once, in TypeScript, and generated as JSON Schema and Python classes | The two languages cannot drift apart. CI fails if generated files are stale |
| D7 | Security baseline | Forced row-level security, sealed credentials, hash-chained audit, outbound guard, isolated networks | Known patterns that hold even when everyone can read the code |
| D8 | Database | PostgreSQL for records about the work. Encrypted Parquet files in object storage for the data itself | Customer rows are never in the same store as accounts and keys |
| D9 | Background work | One jobs table in PostgreSQL, under the same row-level security as everything else | No second system to run and secure. A job and its audit entry are saved together |
| D10 | Data tools | Polars for preparation, DuckDB for reading large files | Fast on one machine, and one engine process can be given a hard memory limit |
| D11 | Methods | Gradient boosted trees, random forest, logistic regression | All three explain themselves exactly. No neural networks in version 1 |
| D12 | Model files | XGBoost's own JSON for trees, a small JSON document for logistic regression | No pickle, joblib or cloudpickle anywhere. A lint rule and a CI check enforce it |
| D13 | Explanations | Exact Shapley values (SHAP) wherever a rating appears | Every score adds up from a starting point to the answer. Stored with the score |
| D14 | Going live | One person with a written reason. A workspace can ask for a second person to approve | Both names are in the audit trail. Nobody approves their own request |
| D15 | Retraining | ChurnGrid may train and suggest. Only a person puts a version live | No silent changes to scores |
| D16 | Jev | Offered as a step that turns text into facts. The organisation's own key, off by default | It never predicts leaving. ChurnGrid works fully without it |
| D17 | HubSpot | A native HubSpot app with a workflow action, "Send record for evaluation" | HubSpot sends a record type and ID. ChurnGrid pulls every field it needs |
| D18 | Outside data | UK Companies House only, off by default | Company numbers leave ChurnGrid only when someone allows it |
| D19 | Sources in version 1 | PostgreSQL, MySQL and MariaDB, SQL Server, Amazon S3 and compatible (R2, MinIO), file upload (XLSX, CSV, TSV, Parquet, JSON Lines), HubSpot, Xero, QuickBooks Online, Sage Accounting, Google Sheets, a CSV from a link | Many small firms keep their clients in a shared sheet, so Google Sheets did not wait for 1.1. Warehouses do |
| D20 | Sign-in | Our own code on Node's cryptography, with known libraries for passkeys, SAML and OpenID Connect. A required second step, passkeys, SAML, OpenID Connect and our own SCIM 2.0 endpoints | Identities stay in our database. Better Auth was the first choice, but it keeps session tokens readable and does not refuse a used code |
| D21 | Matching tables | On any ID two tables share, tidied for case, zeros and punctuation. With no shared ID, on names, each match approved by a person | A wrong match gives one client another's history, so ChurnGrid never decides alone |
| D22 | Written to be public | Everything is written as if anyone can read it: this plan, the app and the engine. No secret, private name or personal detail goes in, not even in history. No protection depends on the code being hidden | Openness cannot be added later, because history cannot be taken back |
| D23 | When, as well as whether | The same method also learns the outcome within 30, 60, 90 and 180 days. The question's own window stays the main score | A date is never predicted. A forecast can be built from the chances |
| D24 | "Did it work?" | Contacted clients are compared with similar ones nobody had contacted, on the same day, with a likely range | It is called a link and never proof, because people chose whom to contact |
| D25 | Email and PDF | Email shows IDs instead of names if the workspace chooses. A finished report never changes | Both are outside ChurnGrid once sent, so they hold as little as is useful |
| D26 | One set of controls | Every button, dropdown, toggle, date and slider is ChurnGrid's own, from one package (4.5) | No screen uses the browser's own dropdown or date picker |
| D27 | New clients from another system | What was sent about a client that no copy has stays until a copy has them, and later values add to it (13.1) | They would be gone with the next copy otherwise, although nothing else knows of them. For known clients the source still has the last word |
| D28 | Which IDs mean an erased record | A person says so for every ID that is nearly the same, and ChurnGrid never guesses. Any other way to write it that comes later is kept out, and an Admin can let one in (FR-175, FR-176) | Two IDs that differ only in a zero or a capital can be one client or two, and nothing in the data says which. Erasing the wrong one cannot be undone |
| D29 | A version that nobody could test | It can go live, once whoever does it confirms that (FR-183) | A small business may never have enough clients who left in its test. Every score says so until a judged version is live |
| D30 | Clients that somebody made up to try the API | An Admin can discard everything that was sent about clients that no copy has, with their scores. Nothing is blocked (FR-184) | They are scored with everyone and named in reports until they are gone, and no copy ever replaces them. Erasing is for real people, and would keep the made-up ID out for good |

### 2.2 Why a TypeScript front and a Python engine

The alternative was one language throughout. All-Python would mean writing sign-in, SSO, SCIM, tenancy, sealed credentials and the audit chain in a language with fewer tested libraries for them. All-TypeScript would mean giving up the mature Python tools for tables and models. Splitting at the engine keeps both strengths.

The cost is a boundary to look after. Three rules keep it cheap:

- The engine holds no accounts, no sessions and no long-lived secrets. It receives a job, reads and writes files, and answers.
- Only the API talks to it, over a private network, with a short-lived signed job token.
- Every message across the boundary is a generated contract type (D6).

### 2.3 Open decisions

| # | Question | Default until decided | Needed by |
|---|---|---|---|
| O1 | Licence | Settled: source-available, under the [ChurnGrid Community Licence](../LICENSE). Free to run and change inside an organisation. Hosting it for others needs a commercial licence | Done |
| O2 | Provider and region for the hosted service | None. Everything runs on containers and S3-compatible storage | Milestone M5 |
| O3 | Prices and plan limits | None shown. Limits are settings, not constants | Milestone M5 |
| O4 | Product name check (trade mark and domain) | "ChurnGrid" as a working name. All addresses use `.example` | Before launch |
| O5 | Whether to list the HubSpot app publicly | Private app installed by link | After M4 |

### 2.4 Facts to confirm before relying on them

These could not be confirmed from public documentation. Each has a task that settles it, and the design works either way. What HubSpot's documentation does say, and what somebody has to try in a real account, is in `docs/HUBSPOT.md` of `churngrid-app`.

| Fact | Why it matters | Safe design until known | Task |
|---|---|---|---|
| How long HubSpot waits for a workflow action to answer. Its documentation does not say | A slow answer could be treated as a failure | Answer within 2 seconds, otherwise reply that the action is waiting and finish by callback | T8.1 |
| Which permission HubSpot's callback needs. Its pages do not agree | The workflow could wait for ever | Expiry of one hour on every waiting action, after which the workflow carries on | T8.1 |
| Whether renewing gives a new HubSpot refresh token. One is said to last until the app is removed | Lost connections | Store a replaced refresh token whenever one arrives, and say so when a connection ends | T8.1 |
| Whether HubSpot signs workflow actions with version 2 only, as documented, or with version 3 too | Version 2 holds no time, so an old request cannot be told from a new one | Check version 3 when it is there and version 2 otherwise. The callback ID stops a repeat (FR-136) | T8.1 |
| How long Jev keeps text, and whether it has a UK or EU region. Its public pages name neither. There is a processing agreement, and keeping nothing can be agreed on request (`docs/JEV.md` of `churngrid-app`) | Whether personal text may be sent at all | Off by default. Text is masked. The switch says plainly where text goes | T8.6 |
| How well Jev's stated confidence matches reality | Whether it can be used as a fact | Use the likeliest answer as the fact, show its probability when a question is tried, and let the leak and value checks judge the result | T8.6 |
| Whether Sage's read-only permission works as described, and that QuickBooks has none | ChurnGrid may be given more than it needs. QuickBooks' public pages show only one permission, for everything. Sage's name `readonly` | The connector contains no code that can write, and only reading calls leave for those addresses | T8.8 |
| Xero's exact read-only permission names, and how long each company's tokens last | Connections could stop, or ask for too much | Ask to read invoices and contacts only, store a replaced refresh token every time, look once a day whether the approval still stands, and say so on the source as soon as it does not. What the documentation says is in `docs/ACCOUNTING.md` of `churngrid-app` | T8.8 |
| Whether Google lets somebody choose the file as part of its sign-in when the app is a website. Its pages describe this for apps on a computer or a phone | Nobody could connect a sheet | A link to a CSV does the same job, without Google's sign-in. What has to be tried is in `docs/GOOGLE-SHEETS.md` of `churngrid-app` | T8.9 |
| Current call limits and prices of all three accounting systems | A first copy of many years of invoices could take days, or cost money | Work to the limits in 6.1. Invoices come a thousand to a call, so a first copy of 100,000 takes a hundred calls and minutes, not days | T8.8 |

### 2.5 Not in version 1

Warehouses (Snowflake, BigQuery, Redshift), streaming, writing SQL by hand, outcomes with more than two answers, predicting an amount or an exact date, planned hold-back groups that would prove contact works, custom Python steps, neural networks, bank holidays and other outside data, a mobile app, billing, several currencies in one question, and languages other than British English.

---

## 3. Words we use

One word for each thing, in the console, the API, the code and this plan.

| Word | Meaning | In code |
|---|---|---|
| **Organisation** | A customer of ChurnGrid. Holds people, sign-in rules and workspaces | `org` |
| **Workspace** | A separate set of sources, questions, keys and history inside an organisation | `workspace` |
| **Question** | What is being predicted, for whom and how far ahead, such as "Which clients are likely to leave in the next 90 days?" | `goal` |
| **Record** | One thing being scored: a client, an account, a deal. Each question chooses its own word | `record` |
| **Outcome** | The yes-or-no answer being predicted. "Yes" is the thing you want to know about, such as leaving | `outcome` |
| **Source** | A place data comes from: a database, a bucket, a file, HubSpot | `source` |
| **Copy** | A dated copy of a source's rows. Only erasing a record changes it (FR-153) | `snapshot` |
| **Shape** | The columns and types a source had at a moment | `schema_version` |
| **Data map** | What the columns mean: the main table, the ID, the outcome, the money, the dates, the joins | `map` |
| **Match** | A person's decision that a name in another table is a certain record | `name_link` |
| **Recipe** | The ordered steps that turn raw tables into facts | `recipe` |
| **Fact** | One thing the model may look at, such as "Days since last ticket". Elsewhere called a feature | `fact` |
| **Reference date** | The day a fact is worked out as of. Nothing on or after it is used | `as_of` |
| **Dataset** | A frozen copy of the exact rows a version learned from | `dataset` |
| **Version** | A trained model. It never changes once made | `model_version` |
| **Untested** | Said of a version whose quality reads "Too few to judge". Its scores may be right, but nobody can say how good they are | `tested = false` |
| **Live** | The one version that answers new scores for a question | `stage = live` |
| **Score** | The chance of the outcome for one record, with its reasons | `score` |
| **Scoring run** | Scoring every active record at once | `run` |
| **Reason** | How far one fact moved this score up or down, in points out of 100 | `reason` |
| **Risk bands** | Where high and medium begin | `bands` |
| **Value at risk** | Chance × monthly fee × contract length | `value_at_risk` |
| **Action** | A thing a person will do about a score, with an owner, a due date and what happened | `action` |
| **Window** | A number of days ahead: 30, 60, 90 or 180. The question's own window gives the main score | `window` |
| **Forecast** | Expected monthly revenue from today's clients, with a likely range | `forecast` |
| **Likely range** | The two values the truth should fall between: 8 times in 10 for a forecast, 19 times in 20 for "Did it work?". The page says which | `low`, `high` |
| **Digest** | The weekly email that lists one manager's own riskiest clients | `digest` |
| **Report** | A frozen summary of one month, for people who do not use ChurnGrid | `report` |
| **Installation** | One running ChurnGrid, with its own database, files and backups. Many organisations can share one | `installation` |
| **Release** | A numbered state of ChurnGrid itself, such as v1.4.0. Never called a version, which is a trained model | `release` |

Avoid in the console: feature, inference, endpoint, artefact, AUC, precision, recall, hyperparameter. The Technical detail tab on a version may use the statistical names, each beside its plain meaning.

---

## 4. Screens

### 4.1 The list

The prototype is the reference for layout, wording and behaviour. A screen is finished when it matches the prototype and its rules here.

| Group | Screen | Address | What a person does there |
|---|---|---|---|
| Before sign-in | Sign in | `signin` | Email and password, passkey or company sign-on |
| | Second step, set-up of the second step, recovery codes, forgotten password | `code`, `enrol`, `forgot` | Enter a six-digit code or a recovery code. First time: scan a QR code and save eight codes |
| | Create an organisation | `signup` | Become its Owner |
| | Choose a workspace | `workspaces` | Open, or create |
| Setup | Setup guide | `setup` | Seven steps: Purpose, Connect, Map, Prepare, Check, Train, Result. Can be left and resumed |
| Work | Overview | `overview` | See value at risk, every active record as a grid coloured by risk, and who to contact first |
| | Clients (named by the question) | `clients`, `client` | Search, filter and sort. Open one for its score, reasons, when it may leave, timeline, source data, related rows and actions |
| | Score one | `score` | An existing record, a new record, or "what if" |
| | Actions | `actions` | Follow up, and record what happened |
| | Did it work? | `impact` | See whether contacted clients stayed more often than similar ones, by kind of action |
| | Revenue forecast | `forecast` | See expected monthly revenue for six months, the likely range, and who it depends on |
| | Reports | `reports`, `report` | Set up the weekly digest and see it as each manager will. Make, read and download the monthly report |
| Data | Sources | `sources`, `source` | Connect, sync, see copies and shape history, settle a changed shape |
| | Data map | `map` | Say what columns mean, join tables, and approve matches made by name |
| | Recipe | `recipe` | Turn steps on and off, see each step's effect, add a Jev question |
| | Data health | `health` | See what is missing, out of date or not matched, with the most useful fix first |
| Models | Train | `train` | See whether the data is good enough, choose methods, train |
| | Versions | `versions`, `version`, `compare` | How good is it, What drives it, Where it came from, Technical detail. Put live, go back, compare |
| | Scoring runs | `runs` | Score everyone, score a file, open a past run |
| | Monitoring | `monitor` | Did past scores come true, has the data changed, retraining rules |
| Record | History | `history` | Every saved version of every setting. Compare and restore |
| | Audit trail | `audit` | Who did what. Filter, open, check the chain, export |
| Manage | HubSpot | `hubspot` | Connect, match record types to questions, try the workflow action |
| | Developers | `developers` | API keys, Guide, Try it, Webhooks |
| | Settings | `settings` | Question and bands, Workspace, Team, Sign-on and SCIM, Connections, Privacy |
| | Installation | `installation` | See whether every part works, when the last backup was made and which release runs. Only in the organisation that runs the installation (FR-177) |
| | Your account | `account` | Second step, recovery codes, passkeys, trusted devices, sessions, which emails to get |

Everywhere: the workspace and question switchers, Find (Ctrl K), notifications, light and dark, your menu. Find also opens **Components**, the page in 4.5. The product has it in development builds only.

### 4.2 Rules for every screen

- **FR-1** Business result first. Technical detail sits behind a tab or a "Show" control.
- **FR-2** Every list has an empty state that says what to do next. Every long task shows progress and can be cancelled. Every failure says what happened and how to fix it.
- **FR-3** Controls a role cannot use are shown disabled, with a line saying which role can. The server refuses them too. A refused attempt is recorded.
- **FR-4** Leaving a form with unsaved changes asks first.
- **FR-5** Works from 360 px wide. Tables become cards on a phone. No sideways page scroll.
- **FR-6** Works in light and dark, by keyboard alone, and meets WCAG 2.2 AA. Colour is never the only signal: every band has a word and an icon.
- **FR-7** Every chart has "Show as a table".
- **FR-8** Code samples are always syntax highlighted and have a Copy button.
- **FR-9** Destructive actions say exactly what will go and what will stay. Erasing a record or deleting a workspace asks the person to type its ID or name.

### 4.3 Where the product goes further than the prototype

The prototype really does the cleaning, joining, point-in-time facts, training, calibration, explanations, drift checks, hashing and audit chain, in the browser. These parts are simplified or simulated there.

| Area | Prototype | Product |
|---|---|---|
| Database, S3 and HubSpot connections | Simulated. Made-up tables arrive | Real connections, section 6 |
| Password | None on purpose | Password with strength and breach checks, or passkey |
| Passkeys, SSO, SCIM, DNS checks | Simulated steps with real rules | Real protocols, section 5 |
| Jev and Companies House answers | Made up by a simple rule in the page | Real calls, section 7.4 |
| Files | XLSX, CSV, TSV, JSON Lines up to 20 MB and 50,000 rows | Also Parquet. Up to 5 GB, read in chunks |
| Columns that get overwritten, and joined tables with no dates | Uses today's value for every date | Uses the value each copy held at the time, once there is history (FR-61) |
| Matching by name | Compares every name with every client, in the browser | The reader looks up likely names in an index first, so that 100,000 names meet 50,000 clients in under a minute (FR-117) |
| Trees | Our own small implementation | XGBoost |
| Changing a data map while a version is live | The live version keeps its own map and recipe | The same |
| Erased records and old versions | Lists which versions learned from the record and the date to replace them by | Also refuses to put such a version live after that date (FR-154) |
| Lock after five wrong codes | Explained, then lets you carry on | Enforced (FR-17) |
| Asking for a code again before risky changes | Not asked | Enforced (FR-18) |
| Comparing versions tested on different months | Warns | Also offers to test the older one again on the newer months (FR-99) |
| Actions and later training | Actions are recorded | Also notes when many training rows had an action (FR-95) |
| Xero, QuickBooks and Sage | Simulated approval. Made-up invoices arrive | Real connections, section 6.1 |
| Google Sheets and links | Simulated. Made-up rows arrive | Real connections, section 6.1 |
| Whether a version is as good for everyone | The same sums, on the prototype's own data. In one company the builders pay late for a reason that no column knows | The same, by the engine (FR-172) |
| Weekly digest | Shown on the page. Nothing is sent | Sent by email, with refused addresses and opt-outs handled (FR-149, FR-171) |
| Monthly report | The PDF is really made, in the browser | Made by the worker, and kept in encrypted storage. It can also be read aloud (FR-160) |
| Past contacts in "Did it work?" | Made up, with a known effect built in | Your own finished actions |
| Scoring a file | At once, up to 2,000 rows, and gone when the window closes | In the background, up to 100,000 rows, and there for 7 days (FR-91) |
| Exports | Copy to the clipboard | Copy, or a file download |

| Adding a source | A tick for each table | A tick, a type and examples for each column too, and a say in how the file is read (FR-43) |
| Trouble with a connection | One simulated failure | Each cause beside the field it is about, a certificate authority of your own, and the SQL for a sign-in that can only read |

### 4.4 The look: Crisp

Compact, square and quiet, shown on the design style page (`style/`), which first compared four versions. The prototype's style sheet holds the same values as the product's, in one block at the top.

| | Mouse | Finger, or under 820 px |
|---|---|---|
| Height of a button or field, and of a small one | 30 and 24 px | 44 and 40 px |
| Text, and small text | 14 and 13 px | 16 px in fields, so that phones do not zoom |
| Space above and below a table row | 4 px | 9 px |
| Corners | 3 to 4 px | The same |

- **FR-166** **Status in a list** is a coloured dot and a word. The filled label is only for the status of the page itself.
- **FR-167** **What can be done with a row** shows on the row somebody points at or reaches by keyboard, and always on a touch screen.
- **FR-168** **Filters** sit behind one button. Each one in use is a chip that can be removed by itself.
- **FR-169** **Key figures on a list page** are one line of text. The large ones are for the Overview.
- **FR-170** **Icons** are the outlines of IBM Carbon (Apache-2.0), copied in by a script, always beside a word unless the control has a name of its own. The package itself is not installed, because it reports its use.

### 4.5 Controls

One package draws every control, and the **Components** page in the prototype shows each one in every state: normal, pointed at, focused, pressed, chosen, wrong, not available and working. A control that is not on that page does not exist yet, and is added there before a screen uses it.

| Control | Use it for | Rules |
|---|---|---|
| Button | Doing something | One primary button on a screen or dialog. Red only for what removes or cannot be undone. While working it says so, turns and cannot be pressed twice |
| Dropdown | One choice from a list | Up to five options open as a plain list. **More than five get a search box** |
| Suggest box | A value that may be new, or one of thousands | Suggests while typing and accepts anything. Shows the ID beside a name |
| Date | A day | Typed day first, or picked from a calendar |
| Search | Narrowing a list | Has an icon, and a clear button once something is typed |
| Toggle | On or off, at once | Never inside a form that has a Save button |
| Checkbox | Several choices, or agreeing | Waits for the form to be saved |
| Choice | One of two to four things worth seeing together | Otherwise use a dropdown |
| Slider | A number where the feel matters more than the figure | The figure is always written beside it |

- **FR-162** **No browser dropdowns or date pickers.** They cannot be styled, searched or tested the same way everywhere. A real form field stays underneath, so forms, saving and undo behave as normal.
- **FR-163** **Searching a dropdown** matches every word typed, in any order, and ignores capitals and accents. It shows at most 100 matches and says how many more there are. When nothing matches it says so. The rule for when search appears is one number in one place.
- **FR-164** **Keys.** Up and Down, Home and End move. Typing jumps to a match. Enter chooses. Escape closes the list and leaves the dialog behind it open. Tab moves on. In the calendar, arrows move by day and week, Page Up and Page Down by month, and with Shift by year. Focus returns to the control afterwards.
- **FR-165** **Placing.** A list opens above everything, including dialogs, turns upwards when there is no room below, never leaves the screen and stays attached while the page scrolls. On a phone each option is at least 44 px high, and the keyboard only appears when the search box is touched.

---

## 5. People and access

### 5.1 Roles

A person has one role in each organisation. The role applies to all of its workspaces.

| Role | For |
|---|---|
| Owner | Accountable for the organisation. At least one, always |
| Admin | Runs it day to day |
| Analyst | Builds and trains, and puts versions live |
| Account manager | Works with clients and scores |
| Viewer | Reads |

### 5.2 Permission matrix

The same table drives the console, the API, the HubSpot app and the tests. It lives in one file, `packages/contract/src/permissions.ts`.

| Permission | What it allows | Owner | Admin | Analyst | Account manager | Viewer |
|---|---|:--:|:--:|:--:|:--:|:--:|
| `read` | Read records, scores, versions and history | ✓ | ✓ | ✓ | ✓ | ✓ |
| `act` | Score one record and work on actions | ✓ | ✓ | ✓ | ✓ | – |
| `build` | Sources, data map, recipe, training, scoring a file and making a report | ✓ | ✓ | ✓ | – | – |
| `promote` | Put a version live, go back to an earlier one, score everyone | ✓ | ✓ | ✓ | – | – |
| `config` | Questions, risk bands, retraining, how long things are kept, and who gets the digest and the report | ✓ | ✓ | – | – | – |
| `keys` | API keys, webhooks and connections | ✓ | ✓ | – | – | – |
| `team` | Team, roles, company sign-on and SCIM | ✓ | ✓ | – | – | – |
| `audit` | Read and export the audit trail | ✓ | ✓ | ✓ | – | – |
| `privacy` | Export and erase a person or a record | ✓ | ✓ | – | – | – |
| `workspace` | Create workspaces | ✓ | ✓ | – | – | – |
| `destroy` | Delete a workspace, a question or the organisation | ✓ | – | – | – | – |
| `installation` | See how the installation is doing, and decide what a restore brought back | ✓ | – | – | – | – |

- **FR-10** Only an Owner can make or remove another Owner. The last Owner cannot leave, be removed, suspended or given another role.
- **FR-11** Invitations last 7 days, work once and are tied to the invited address.
- **FR-12** Removing or suspending someone ends all their sessions at once. Where a directory does it to somebody who also belongs to another organisation, only the sessions that its own company sign-on made end, and the others open nothing of it any more.

### 5.3 Signing in

- **FR-13** Email and password, or a passkey. Passwords are at least 12 characters, checked against known breached passwords by partial hash, and stored with Argon2id.
- **FR-14** A second step is required for everyone and cannot be switched off. It is a six-digit code from an authenticator app (RFC 6238, 30 seconds, one step of clock drift allowed), set up by QR code or typed key. A code works once: the last accepted time step is stored and an earlier or equal one is refused. A passkey that checks a fingerprint, face or PIN counts as both steps.
- **FR-15** Eight recovery codes, shown once, stored only as hashes, each usable once. Making new ones cancels the old set.
- **FR-16** "Trust this device" lasts 30 days by default (never, 7 or 30). Sessions last 12 hours by default (4, 8, 12 or 24). Owners and Admins set both for the organisation. A session belongs to the browser that signed in. When its cookie comes from another browser or system, somebody has copied it, so the session ends for both and the audit trail says why. A new version of the same browser changes nothing.
- **FR-17** Five wrong passwords or codes lock the account for 15 minutes, and its owner is told by email. An address that tries many accounts is slowed down too. The answer never says whether the email exists.
- **FR-18** Asked again for a code or a passkey, unless one was given in the last 10 minutes: making an API key, showing a SCIM token, changing SSO, erasing a record, deleting a workspace, changing someone's role or inviting an Owner or Admin, moving to a new phone, making new recovery codes, adding a passkey.
- **FR-19** Your account lists passkeys, trusted devices and current sessions, and can end each one.
- **FR-20** The authenticator secret is sealed with the organisation's key (SEC-10). Moving to a new phone keeps the old one working until the new one is confirmed.

### 5.4 Company sign-on and SCIM

- **FR-21** SAML 2.0 and OpenID Connect. An email domain must be proved by a DNS TXT record at `_churngrid.<domain>` before it can be used, and belongs to one organisation only. It passes to another that proves it once the first record is gone. Each organisation has addresses of its own under `/api/sign-on/<organisation>`, so one company's answer can never be taken for another's.
- **FR-21a** Only an Owner gives or changes the provider's details, because whoever runs the provider can sign in as anyone at the company, Owners included. Admins look after the domains, the test, the switch and the sign-in rules. Changing the provider, switching it off or removing a proved domain ends every session it made. Nobody who came in through it can do any of these, make sign-on required, choose who keeps other access, or make, change or remove an Owner.
- **FR-22** SAML: assertions must be signed, with an RSA key and SHA-256 or SHA-512, `InResponseTo`, audience, recipient and time limits are checked, each assertion works once, and sign-in started by the identity provider is refused. OpenID Connect: authorisation code with PKCE, `state`, `nonce`, and issuer and audience checks.
- **FR-23** A test sign-in must succeed before sign-on can be switched on. It can then be made required. Before it is required, one Owner must be named who keeps other access in case the provider fails.
- **FR-24** Someone signing on for the first time gets the role chosen in settings, or the role in a waiting invitation: Viewer, Account manager or Analyst. Never Admin or Owner. Someone invited as one of those opens the invitation first.
- **FR-24a** A session made by company sign-on opens only that company's organisation, and cannot change the person's password, passkeys or second step. When it is asked to prove itself again (FR-18), it goes back to the provider, which must have asked the person to sign in within the last five minutes.
- **FR-25** SCIM 2.0 at `/scim/v2/Users` and `/scim/v2/Groups`, following RFC 7643 and 7644, with filters on `userName`, `externalId` and a group's name, paging and PATCH. No bulk changes, sorting or searches by POST, and it says so. The user name is the email address. A directory reaches only people whose address is in a domain its organisation has proved: anyone else is not there. Tokens begin `scim_`, are stored as hashes and at most two are active, so that they can be replaced without a gap.
- **FR-26** Each directory group maps to a role, never Owner. Somebody in several gets the strongest, and somebody who leaves them all gets the role for a first sign-in. While a directory is connected, a role that a group gave is changed in the directory. `active: false` suspends the person and ends their sessions. SCIM can neither change nor remove an Owner, and answers 403. Its changes stay in its own organisation: it renames an account, or gives it another address, only when that account belongs to no other. A new address also needs a role that the directory could have given, and it ends every way in that the account had: password, passkeys, second step and links. So does removing somebody who belongs to no other organisation. Of somebody it added, a directory is told no name that it did not give. At most two of its requests are worked on at once, and after too many the answer is 429 with the time to wait.
- **FR-27** Every one of these events is in the organisation's audit trail, with "Directory" or the person as the actor.

### 5.5 Workspaces and questions

- **FR-28** A workspace has a name unique in its organisation and keeps its own sources, questions, keys, webhooks, connections, retention and audit trail. Nothing is shared between workspaces.
- **FR-29** A workspace holds up to 20 questions about the same sources. Each question has a data map, a recipe, versions, runs and scores of its own. A question holds: a name, which no other question in the workspace has; the outcome in words (will, did, did not, such as "leave", "left", "stayed"); what one and several records are called; how far ahead it looks (30, 60, 90 or 180 days); and how many months a client is worth when no contract length is mapped. These words appear on every screen, and no word of another question does. The address of a page names the question, so a link shows the same one to everybody. Changing how far ahead it looks needs a new version to be trained, and the console says so for as long as the live version looks a different number of days ahead.
- **FR-30** Risk bands belong to the question. They start at high 25% and medium 10%. After the first training in the setup guide, if the usual rate is 12% or more, they are moved to fit it, unless somebody has already moved them. The settings page shows how many records fall in each band as the lines move.
- **FR-31** The setup guide uses the same components as the separate pages, saves after every step, can be left and resumed, and can start again for another question. How far somebody has come is not in the audit trail, like a draft.

---

## 6. Bringing data in

### 6.1 Sources

| Source | Signs in with | Reads by | Notes |
|---|---|---|---|
| PostgreSQL | Host, port, database, user, password. TLS with the certificate checked | Read-only transaction, server-side cursor, a changed-since column where there is one | ChurnGrid tests whether the user can write and warns if so |
| MySQL or MariaDB | As above | Read-only transaction, streaming rows | |
| SQL Server | As above | Snapshot isolation where allowed, streaming rows | The server cannot enforce read-only, so the write test matters more |
| Amazon S3 or compatible | A read-only role with an external ID (AWS), or access keys for R2 and MinIO | List under a folder, read new or changed objects | CSV, TSV, JSON Lines, Parquet, XLSX |
| Upload a file | – | Resumable chunks up to 5 GB | XLSX, CSV, TSV, Parquet, JSON Lines |
| HubSpot | OAuth, as a HubSpot app | Batch read, then changed-since search | Companies, deals, contacts and tickets, with the links between them |
| Xero | OAuth, approved inside Xero | All sales invoices each time, a thousand to a call, so that none that was changed or removed is missed | [Xero's limits](https://developer.xero.com/faq/limits): 60 calls a minute and 5 at once for each company, and 1,000 or 5,000 a day by plan. New apps ask for [invoices only](https://developer.xero.com/faq/granular-scopes) |
| QuickBooks Online | OAuth, approved inside QuickBooks | All sales invoices each time, and all payments, because only a payment says when an invoice was paid | Its public pages show no read-only permission, see 2.4. The dialog says so. A contact has no number there |
| Sage Accounting | OAuth, approved inside Sage | All sales invoices each time, two hundred to a call | Tokens last minutes, so renewal is constant. Permission to be confirmed, see 2.4. An approval opens every company of the person who gives it, so only somebody with one company can connect it |
| Google Sheets | OAuth, approved at Google, where somebody chooses the one sheet | The whole sheet each time, as a workbook, so that dates stay dates | Up to 10 MB, which is the most that Google gives out at once. Google has no permission that only reads one file, see FR-178 |
| CSV from a link | The link itself, which is sealed like a password | The whole file each time | `https` only, up to 200 MB. XLSX, TSV, JSON Lines and Parquet work too, because the content decides (FR-37) |

- **FR-32** Adding a source is always the same four moves: choose a kind, sign in and test, choose tables, name it. It works the same in the setup guide and on the Sources page.
- **FR-33** Testing reports the exact stage that failed: name not found, address refused, no answer, certificate not trusted, sign-in refused, nothing readable. It never shows the driver's raw message, which can hold secrets. After five failed sign-ins the source waits 15 minutes, so that ChurnGrid cannot be used to guess passwords or lock out an account.
- **FR-34** Credentials are written once, sealed (SEC-10) and never shown again. Editing a source means entering them again.
- **FR-35** The Connections page lists the fixed addresses ChurnGrid connects from, for the customer's firewall.
- **FR-36** ChurnGrid never accepts SQL from a user. Table and column names come from the database's own catalogue and are quoted by the driver.
- **FR-139** **Accounting systems** are approved in the accounting system itself, so no password or key is typed into ChurnGrid. It copies sales invoices only: who, how much, when due and when paid, and the number the firm gave each contact. A service may send more with a contact, such as its address. That is thrown away at once and never stored. It never asks for payroll, bills or journals, and holds no code that can write. The approval can be withdrawn from either side, and ChurnGrid notices within a day. Whoever runs an installation makes its own app at each service, and one that has none says so.
- **FR-140** All three arrive as the same table, **Sales invoices** (contact and its number, invoice number, invoice date, due date, paid date, amount, currency, paid or not), so one recipe works with any of them. Contacts rarely carry the client's ID, so they are matched on a shared number where there is one, and otherwise by name with a person's approval (FR-114 to FR-116).
- **FR-178** **Google Sheets** are approved at Google, and the person who approves chooses one sheet there. ChurnGrid asks for the permission that covers chosen files only, so it cannot see anything else in their Drive. That permission also allows changes, because Google has none that only reads one file. The dialog says so, and ChurnGrid refuses to send anything there but questions (T-24). Every visible tab that holds a table can be copied. The approval can be withdrawn from either side, and ChurnGrid notices within a day, as it does when the sheet was deleted or is no longer shared. Removing the source ends the approval at Google too, unless another source lives by the same Google account, because Google ends all of an account's approvals at once. An installation without an app of its own at Google says so, and points to links.
- **FR-179** **A link** that gives a CSV is copied like any other source. Whoever has a link can read what it leads to, so it is treated as a password: sealed, never shown again, and only its server is named. Pasting the address of a Google sheet itself says what to do instead. The steps for making a link say plainly that a published sheet can be read by anybody who has it, and that connecting it is safer. A link that gives a web page, such as a sign-in page, is refused as that. ChurnGrid follows a link that leads on to another address, because links to shared files do, under SEC-21.
- **FR-180** For a sheet and a link, the heading row, the separator and the way of writing text can be corrected in the preview, as for a file (FR-38). The heading row can be when the sheet or the file holds one table. With several, ChurnGrid finds the headings of each by itself. What was chosen holds for every later copy, and goes on when somebody connects the sheet again or changes the link, unless most of the columns are found without it.

### 6.2 Reading files safely

| Check | Limit | What the person sees |
|---|---|---|
| Size | 5 GB by upload, 200 MB from a link | The limit, and that a database or S3 suits larger data |
| Columns | 200 for each table | How many there are, and to remove those not needed |
| Text in one cell | 4,000 characters kept | A count of shortened cells |
| Unpacked size of an XLSX | 200 times its packed size, and 4 GB in all | "This workbook is not what it seems" |
| Macros | Refused, whatever the file is called | "ChurnGrid never opens files that can run code" |
| `DOCTYPE` or `ENTITY` in a workbook | Refused | "This workbook has unsafe content" |
| Old `.xls`, password-protected or damaged files | Refused | Save it again as `.xlsx` |
| A quotation mark never closed | Refused | The line it starts on |
| Rows with more values than headings | Left out | How many, and their row numbers |
| Encoding | UTF-8, UTF-16 and Windows-1252 are recognised | A warning if characters could not be read |

- **FR-37** The type is decided by looking at the content, never by the name or the browser's claim.
- **FR-38** The separator, heading row, dates stored as numbers in XLSX, and thousands separators are detected and shown in the preview, where they can be corrected.
- **FR-39** Formulas are never worked out. The value saved in the file is read. Text beginning `=`, `+`, `-` or `@` is kept as text, and is made harmless in every file ChurnGrid writes (SEC-24).
- **FR-40** Files are parsed in a separate process with no network, no credentials, a read-only disk, 2 GB of memory and a time limit (SEC-23).

### 6.3 Types and profile

- **FR-41** Each column gets a type from a sample of up to 200,000 rows spread across the table: number, date, yes or no, category, ID, text, long text or empty. A type is chosen if at least 95% of filled values fit. The rest become blank and are counted, with examples shown. A yes-or-no column with a third word, however rare, is a category, because "notice" beside "active" and "left" matters most. Values that look like codes, and numbers in a column named as an ID, are IDs even when they repeat.
- **FR-42** Dates such as 03/04/2025 are ambiguous. The column is searched for a value that settles it (a first part over 12). If none does, day first is assumed for a UK organisation, and the preview says so and can be changed.
- **FR-43** The preview shows, for each column: what it holds, share blank, number of different values, and examples. Columns that look like contact details, card numbers or national insurance numbers are flagged and left out by default.

### 6.4 Copies, syncing and changed shapes

- **FR-44** Every sync makes a dated copy with a row count and a fingerprint (SHA-256). Nothing changes it afterwards, except that a record is erased from it (FR-153). Unchanged parts are shared between copies, so hourly syncs stay cheap.
- **FR-45** Schedules: every hour, daily, weekly or by hand. Two syncs of one source never overlap. A failed sync is tried again three times with growing waits (1, 4 and 16 minutes), then someone is told. The page says so meanwhile and offers *Try now*. Times are UK time until a workspace has a time zone of its own. The schedule pauses while a change has to be settled or a sign-in is refused, because asking again and again with an old password could lock the customer's account. The last good copy stays in use, and pages show its date.
- **FR-46** The columns of each copy are compared with the last. A new column is noted, and can be copied from then on with one button. It is not used until mapped. A column counts as retyped when a fifth more of its values no longer fit than last time. A missing, renamed or retyped column that a question uses stops the sync, marks the source "Changed shape", and keeps the last good copy in use.
- **FR-47** For a missing column, ChurnGrid looks for a new column whose type, range and values match row for row, and offers: *These are the same column* or *They are different*. A person decides. The choice is recorded as a new shape version and applies to later syncs. A renamed column keeps the name it had in ChurnGrid, so whatever was built on it goes on. One rename is settled with two buttons. Several changes are settled together in one list: what happened to each missing column, how to read each retyped one, and which new ones to copy. *Sync now* stays available, for a source that was put back as it was.
- **FR-48** A source used by a question's data map cannot be removed until the map changes. After removal, its copies are deleted in 30 days unless a live version still depends on them, which is stated.

---

## 7. Map, recipe and dataset

### 7.1 Data map

The map holds: the main table with one row for each record; the ID; the name; who looks after it; the start date; the contract length; the money; the outcome; what to do with every other column; and the joins.

- **FR-49** ChurnGrid suggests the whole map from names, types and values. A column named after what the question asks, such as one with "late" for paying late, comes first as what happened. A person confirms it. Nothing is saved until they do.
- **FR-50** The outcome is one of two kinds. **A date** is best: the day the client left, blank if they have not. **Yes or no**, with the date it was recorded if there is one. With no date, testing falls back to a random split and says that this is weaker (FR-69). Only "yes" means that it has happened. A record with "no" or a blank is still active, so it is scored in every run.
- **FR-51** Every column has one use:

| Use | Meaning | Suggested for |
|---|---|---|
| Use | The model may look at it | Numbers, categories, yes-or-no |
| Show only | Shown to people, never to the model | Names, IDs, long text, contact details |
| Only known afterwards | Filled in once the outcome has happened. Left out | Cancellation reason, closed date, status |
| Gets overwritten | Holds today's value, not the value at the time. Left out | Next renewal date |

- **FR-52** A join matches one column of another table to one column of the main table. The main column can be the record's own ID or any other ID it holds, such as a company number or a CRM ID, so two systems that use different IDs still meet. ChurnGrid suggests the best pair and shows the share of rows that find their record. An ID join under 5% cannot be saved while it is on. An ID that belongs to two different records matches neither, and the page says how many.
- **FR-53** Saving a map makes a new version with a note. The page suggests the note from what changed, and a person can write a better one. Drafts are kept until saved or discarded, and never affect live scoring. Discarding asks first. Nobody can save, discard or restore over a draft that somebody else changed after they opened it. A restored version whose rows have to be counted again is a draft until they are, because nobody can say before that whether its joins still fit. A draft says whose it is and lists what it changes. The Data map page also lists every version, and any of them can be compared with another or restored there (FR-102).
- **FR-113** **Tables with dates and without.** Each joined table names the date its rows happened on, if it has one. A table with no date and one row for each record, such as an account tier list, can be used: its columns become facts marked "past values not known" (FR-61). A table with no date and several rows for a record is shown but never used, because nobody can say what was true when. The same goes for a table with dates when the outcome is yes or no without the day it was recorded, because nobody can say which rows came before it.
- **FR-114** **Tidying IDs** is a recipe step with a switch. An exact match always comes first. If there is none, IDs are compared without capitals, leading zeros, spaces or punctuation, so `DEMO-04100`, `demo 4100` and `DEMO04100` are the same. A gap between two digits is kept, so `1-23` and `12-3` stay different. Two safeguards:
  - if two different IDs in the main table would become the same, both are matched exactly as written, and the step says how many;
  - IDs of 15 or 18 characters that mix capitals, small letters and digits keep their case, because in Salesforce the case carries meaning.
- **FR-115** **Matching by name** is offered when no ID matches. ChurnGrid suggests and a person decides. Nothing is used until it is approved.

| How close | Rule | What can be done |
|---|---|---|
| Same name | Identical once capitals, accents, punctuation, "the" and words such as Ltd, Limited, LLP and PLC are ignored, and only one record fits | Approve one by one, or all of these together after a warning |
| Very close | At least 90% alike | One by one, choosing between up to five records |
| Possible | At least 78% alike | One by one, choosing between up to five records |
| More than one fits | Two or more records have the same name | One by one, choosing between them |
| Nothing close | Less than that | Link by hand to a name or ID, or leave |

- **FR-116** A decision belongs to one exact spelling. A new spelling that arrives later waits for a person, and a notification says so. Each decision keeps who made it and when, can be undone, and is saved with the data map as a new version. It is about one column of names and the IDs of one main table, so it says nothing once another ID, name column or main table is chosen. It waits in the draft and counts again if the first one is chosen again. Saving leaves it out, and says how many decisions that is. The audit trail gets one `map.names` entry for each saved version, with how many were approved, refused and taken back. It has no examples, because an entry never holds names (FR-112).
- **FR-117** Closeness is the share of letter pairs two tidied names have in common (the Dice measure). In the product, the reader does this over whole copies. An index of letter pairs finds the likely names first, and only those are compared. The answer is the same as comparing every name with every client. Names stay in the copies, and the database holds only the suggestions for the names of tables that a map joins this way.
- **FR-118** **Not matched is not the same as none.** In a table joined by name, a record that nobody has linked has unknown facts, never a count of zero. The same goes for a record whose own ID for a table is blank, says something like "N/A", or is shared with another record. A name counts as matched from the first row it turns up in, because before that nobody could have known. It also goes for days before a table began: a count over 90 days is unknown until 90 days after the table's first row, and after a year without any row the table begins again. When a table's rows stop, or its last copy is old, its facts are as they were on the last day it can speak for, so that nobody seems to have gone quiet. The same rule holds for past reference dates and for today, and looks only at the rows before each. Rows stopped when nothing came for longer than 30 days and than twice the longest silence before.

### 7.2 Recipe

An ordered list of steps in five groups. Each has a plain title, a reason, a switch, and a "Show" view with its effect on real rows.

| Group | Steps in version 1 |
|---|---|
| **Clean** | Remove repeated records (keep the one with the latest start date, and then the most complete), tidy IDs before matching (FR-114), read dates in every format, tidy spellings, mark blanks as unknown |
| **Join** | One step for each joined table, with its match rate or the number of names approved |
| **Work out** (`derive`) | Months since the start date; months to renewal, from the start date and contract length; what the record pays for each employee or seat; average days late over 180 days, of what fell due; number in the last 90 days; change against the 90 days before; days since the last one; average of a number over 90 days; details from a table with no dates (up to eight columns) |
| **Outside data** (`outside`) | Company age and overdue accounts, from Companies House. Off by default |
| **Jev** (`jev`) | A set question asked of each note or message, summed up over the 90 days before each reference date |

- **FR-54** Blanks are never filled with an average or a guess. The model is told the value is unknown and learns what that means.
- **FR-55** "Tidy spellings" shows every change as was and becomes. Merging uses case, spaces and punctuation, and a list of known alternatives. Anything else is offered, not applied. A person can keep a merged spelling apart, or merge one that is offered, and undo either. ChurnGrid does not suggest the opposite again, not even when another spelling has become the most frequent.
- **FR-56** Saving a recipe makes a new version tied to the map version it was made for. A live version keeps the recipe it was trained with until it is replaced. When a new data map is saved, the steps are suggested again for it and saved as the next version. Spellings that a person kept apart or merged stay as they left them while the column is used, and a step that is still suggested stays switched as it was. A step whose join is off says that nothing comes of it. Reading dates and marking blanks cannot be switched off.

### 7.3 Outside data

- **FR-57** Companies House is asked by company number only, through the organisation's own key, with answers kept for 30 days. An Owner or Admin adds the key under Connections, where it is tried before it is kept. Disconnecting deletes the key and the answers. Facts are dated: overdue accounts are judged as they stood on the reference date, from the filing history. Numbers come from every copy the facts are worked out from, because a client that has left may only be in an older one. While companies are still being asked about, nothing is trained. If the service is down, the facts are unknown and the score says so. What its documentation says, and what somebody has to try with a real key, is in `docs/COMPANIES-HOUSE.md` of `churngrid-app`.

### 7.4 Jev

Jev is TypeSafe's decision model. It reads a piece of text and answers a set question with a probability. ChurnGrid uses it to turn notes into facts that the churn model can weigh with everything else.

- **FR-58** A question is one of three kinds: yes or no ("Does the client sound unhappy?"), a choice, or a score from 1 to 5. It is tried on real notes, with answers and cost shown, before it is added.
- **FR-59** Rules that always apply:
  - Off until an Owner or Admin allows it in the workspace, after reading where the text goes. It uses the organisation's own key.
  - Names, emails and phone numbers are masked first, as far as ChurnGrid recognises them, and every screen says that a name can slip through. Only the mapped text column is sent.
  - The model version is pinned (`jev-1.16.0`), never the moving `latest` name. A change of version makes a new recipe version, because the answers may change.
  - Answers are kept by hash of text, question and model version, so the same note is never paid for twice. One whose answer is lost on the way stays unknown. Answers are kept when Jev is switched off.
  - A monthly limit in pounds. When it is reached, new text counts as unknown and someone is told.
  - The answer is read as data. Text in a note that tries to give instructions can sway one answer about one note, and nothing else (T-14).
  - Jev never answers whether a client will leave, and is not asked for sums, dates or counting.
  - A question that was switched off is still asked while the version that is live learned from it. The screens say so.

### 7.5 One function, one meaning

- **FR-60** **A single function, `prepare`, turns copies, a map, a recipe and a list of (record, reference date) pairs into rows of facts.** Training calls it with many dates for each record. Scoring everyone calls it with today for all records. Scoring one record calls it with one pair. No other code may work out a fact. The recipe version and the function's own version are stored with every model, and a model is only ever asked with the versions it learned from.
- **FR-61** **Facts are as they stood on the reference date.** A joined row counts only if its date is before the reference date. A later payment date on an earlier invoice is treated as not yet paid. For columns in the main table that change over time, such as the fee, and for joined tables with no dates, ChurnGrid uses the value in the newest copy made before the reference date. For dates before its first copy, it can only use the earliest value it holds. For today, it uses the copy in use, even one made this morning. Which record a row belongs to does not depend on the date: the IDs in the newest copy decide, and an ID that only an older copy has stays with the record it had. An average of values that are filled in later, such as the hours of a ticket once it is closed, counts as not known before the newest copy. So do the average days late once a row is paid and nobody knows when. Such a row is left out on every date. The recipe marks each such fact "past values not known before (date)", the version page repeats it, and the share fades as copies build up.
- **FR-119** A single record sent through the API brings its own related rows, so no matching is needed. Whoever sends it can say that a table could not be matched to it, and its facts are then unknown. A stored record is scored with the map version, tidying and approved names that its model learned from.
- **FR-62** Training rows: 24 reference dates, one in each month, the last one early enough that its outcome is already known. The day changes by a fixed rule: mostly five days earlier in the month than the one before, and never past the 27th. So a version does not learn what is only true on the first of a month, such as "billed today". Only the month decides the day, so the same data always gives the same dates, and a newer copy adds a date without moving the others. A record takes part once it is at least 30 days old and until the outcome happens. Without a start date, it began with its first row in another table. For a yes-or-no outcome there is one row for each record, at the date it was recorded. If the data has such a date, a record without one is left out. If not, each record is taken as the newest copy has it.
- **FR-63** A dataset is saved for every training: the rows, the facts, the copies, map and recipe used, and a fingerprint of what the rows hold and what the facts mean. Nothing is saved while a check in 8.1 stops training. It can be rebuilt from those parts, and CI proves this gives the same fingerprint. Facts from Companies House are the exception: its answers are deleted after 30 days (FR-57), so only the dataset itself keeps them. Those from Jev are another when some were still missing: what comes later fills them in.

---

## 8. Models

### 8.1 Is the data good enough?

Checked on the Train page and in setup, before anyone can train.

| Check | Stops training | Warns |
|---|---|---|
| **FR-64** Records with history | Fewer than 100 | Records that older copies have and the newest one lacks. Records with neither a start date nor a dated row, which seem to have been there for all of the time. A joined table whose rows stopped |
| **FR-65** Known "yes" outcomes | Fewer than 30, or fewer than 30 records that ended otherwise | Fewer than 100, or fewer than 25 in the test: results are marked "Low confidence" everywhere they appear |
| **FR-66** Dated outcomes | – | No dates: weaker, random test. Records left out because nobody recorded the day. For every record the outcome has happened already, or the start is still to come, so there is nobody to score |
| **FR-67** Leaks | A single fact separates the outcomes almost perfectly (over 95 in 100), by its size or by its separate values. Judged row by row, and also record by record for facts whose past values are not known, because a value that was changed when the client left, such as a fee set to zero, stands in for all the dates before. The first copy that holds such a record is what is judged. For the months since the start and to renewal it is the start date and the length that are judged, because leaving when a contract ends is what there is to learn. For an average out of a joined table with dates it is the row in the middle of the time of each "yes" record. The others are always judged by the same days, so that a price that went up for everybody is no sign. Also a column that is filled in for over 60% of one group and under 5% of the other, and a table with no dates that covers one group far more than the other (a gap over 50 points), such as a list that holds only current clients. Also one value that over 60% of the "yes" records have and hardly anybody else. A table with dates stops training only when the clients who left have lost their rows | The same, once fewer than a quarter of the "yes" records have such a value. A fact over 85 in 100 record by record, or a gap over 25 points, with at least 30 records in both groups. A value that is held almost only by "yes" records, and by too many for chance |
| **FR-68** Balance | – | Over half the rows are "yes" |

Every stop says what is missing and offers the next move: *Add a source*, or *Leave it out*. Nobody can allow a fact that a leak check stopped, whatever their role. A model that knows the answer would look perfect in its test and fail in use. While there is no model, ChurnGrid still shows clients by renewal date, labelled as a plain list and not a prediction.

### 8.2 Testing honestly

- **FR-69** With dated outcomes, the test is on the latest quarter of the reference dates (at least three, and more if needed to reach 25 "yes" outcomes, never over half). Training stops a full prediction window earlier. Rows in the gap are used for neither, because their outcomes overlap the test period. Without dates, a quarter of records is held back at random, by record. At least 10 different records with a "yes" must be in the test, otherwise the quality reads "Too few to judge", and such a version can only go live as FR-183 says. The same record on several dates counts once. With dates but fewer than six of them, the test is at random too, and the page says which of the two it was.
- **FR-70** Chosen methods are compared on the same split: gradient boosted trees, random forest and logistic regression. The winner is the one that ranks true "yes" cases highest (average precision). The others stay visible with their results.
- **FR-71** Rare outcomes are weighted by the square root of the ratio of "no" to "yes", up to 12. No rows are copied, removed or invented.
- **FR-72** Chances are calibrated, so that of the records given 30%, about 30 in 100 do leave. This uses three passes over the training months. In each pass a record's rows are all on the same side.
- **FR-73** The winner is then refitted on all months. The published results always come from the test before the refit, and the page says so.
- **FR-74** Every version is compared with two plain alternatives: picking at random, and sorting by the single best column, where being one value of a category counts as a column too. If it does not clearly beat the simple rule, the page says so and suggests using the rule until there is more data. A version that is no better than guessing never beats it.

#### Is it as good for everyone?

A version can be good on the whole and poor for a part: one sector, new clients, the largest. Whoever acts on its scores has to know for whom they cannot rely on them, before they call anybody or offer a discount.

- **FR-172** For every version, ChurnGrid looks at the groups that the data has, on the months of the test: the time since the start (under one year, one to three, and longer), the size by money (the smallest and the largest fifth, and those between), and the values of a category such as a sector, the 10 most common of each, and yes or no. At most 12 facts are looked at, and values left out are not shown. Those of whom a fact is not known are a group too. Where a group ends is decided on the training months alone. A group of fewer than 10 records is not shown.
- **FR-173** Each group says how many records it has, how many left, how many of those were in the riskiest tenth, how often a pair is ranked correctly, and how many were expected to leave, as a whole number. There are three findings and no others: it is **harder to tell apart** who will leave there than in the other groups of the same fact, by at least 10 pairs in 100; or **more left**, or **fewer left**, **than it said**, by at least a quarter of what it said. What is wrong for everybody alike, such as all chances being too low, is taken off first, and at least a quarter has to be left after that too. A group whose clients are all much the same is harder to tell apart for any version, and that is said as well, because the order there is of less use. A group in which fewer than 10 left, and fewer than 10 were expected to, reads **too few to tell**. All others read **no clear difference**, which is not the same as none.
- **FR-174** Luck is not a finding. One record counts once, however many months it was in the test for, and the more groups are looked at, the clearer each has to be, so that luck in the test names any group at all in at most 1 version of 20. What the version itself learned slightly wrong can be a finding too, and is often smaller for new clients than the test showed, so the page says that a score may be too low or too high, never that it is. The version page shows the one or two clearest findings first, in plain words and with the numbers behind them, and all groups behind "Show all". A version that is no better than guessing, or too few to judge, has none of this, because it is no use to anybody.

#### When, as well as whether

- **FR-141** With dated outcomes, the winning method also learns the outcome within 30, 60, 90 and 180 days. Each window is trained and tested on its own months by FR-69, and is left out if it has fewer than 30 past "yes" records to learn from or 10 to be tested on, or as few that stayed. The version page shows how each window did: how many were expected, and how many left.
- **FR-142** The question's own window is always the main score, and its number is the same everywhere. A longer window can never show a lower chance than a shorter one. ChurnGrid says "within 60 days", never a date, and never fills in a window the version did not learn.

### 8.3 What people are shown

| Shown first | Behind Technical detail |
|---|---|
| "49 of its riskiest 175 really left. By chance: 12" | Average precision, area under the curve |
| "Puts a client who left above one who stayed 83 times in 100" | Brier score and its baseline |
| A chart of how many are found as you work down the list, against chance and the simple rule | Calibration by eighths |
| What drives it: average push of each fact, in points | Settings, seeds, library versions |
| Is it as good for everyone? The one or two groups for which it is not, and all groups behind a control | – |
| At a chosen risk line: how many flagged, how many right, how many missed | Counts for the split and the gap |

- **FR-75** Quality words: **Good** from 80 in 100, **Useful** from 68, **Weak** from 58, otherwise **No better than guessing**. The number is the share of pairs ranked correctly. It also reads "No better than guessing" when luck alone would rank as well one time in 100, counting each record once. The numbers on this page count a record once for each test month, and the page says how many different records those are. A version that is "No better than guessing" can be kept but not put live. One that is "Too few to judge" can (FR-183): the first was tested and is of no use, and of the second nobody knows.
- **FR-76** Training runs in the background, shows which method and pass it is on, can be cancelled, and tells the person when it finishes. A cancelled run leaves nothing behind but an audit entry.
- **FR-77** The same dataset, settings and seed give the same model fingerprint on the same engine version. CI checks it.

### 8.4 Model files

- **FR-78** A version is a bundle of plain data: `manifest.json` (facts, types, categories, reference distributions, calibration, lineage, library versions) and `model.json` (XGBoost's own JSON, or weights for logistic regression). Random forests are trained with XGBoost too, so there is one format and one explainer.
- **FR-79** The bundle's fingerprint is stored in the database and checked before it is opened. A mismatch refuses to load, raises an alert and keeps the previous version answering.

---

## 9. Scoring, reasons and action

### 9.1 One record at any time

- **FR-80** A record can be scored by ID (using everything already known, as of now) or by sending a full record, with related rows if wanted. It works on the Score one page, through the API and from HubSpot, with the same function and the same answer.
- **FR-81** What comes in is checked against the live version's own map:

| Problem | Result |
|---|---|
| Unknown field, not a number, not a date such as 2025-03-14, below zero, start date in the future | Refused with a message for each field, 50 at most (422). A stored record is scored as it is |
| Missing value | Scored as unknown, with a warning |
| Category never seen in training | Counts as "other", with a warning |
| Number over 1.5 times the highest seen, which is rounded up so that it is nobody's own number | Scored, with a warning to take care |
| No related rows sent | Facts about them count as none, with a warning. Unknown for a table with no dates, or when the sender says that nobody has matched them |
| The record has already left | Scored, with a warning |

- **FR-82** The answer says which version and recipe answered, the date the data goes up to, the chance, the band, the starting point, the value at risk, the reasons, any warnings and the time taken.
- **FR-83** The answer is kept with its ID for as long as the retention rule says, so that "why did we say that in March?" can be answered.
- **FR-84** "What if" lets someone move the facts that matter most and see the chance change. It is never saved, and says plainly that it shows how the model reacts, not that changing the fact would keep the client.

### 9.2 Why

- **FR-85** Reasons appear wherever a rating does: Overview, Clients, one client, Score one, scoring runs, a scored file, comparisons, the API, webhooks and HubSpot.
- **FR-86** Reasons are exact Shapley values. For trees, the path-dependent method built into XGBoost; for logistic regression, the weight times the distance from the average. Parts of one fact, such as each value of a category, are added together.
- **FR-87** They are shown in points out of 100. The method works on the model's internal scale, so the parts are scaled in proportion to add up exactly from the starting point to the score. The starting point is the chance of a record with nothing unusual about it. It is not the share who leave, which is usually higher, so no page calls it the average. When two strong reasons pull against each other, one alone can be over 100 points. The original values are kept too. Technical detail explains this in one sentence.
- **FR-88** A reason shows the fact, its value for this record and its push: "Months to renewal: 1.7 months, +14 points". Wording is about the model, never about cause.

### 9.3 Everyone

- **FR-89** A scoring run covers all active records, which is everyone who has started and for whom the outcome has not happened (FR-50): after each sync, once a day if no sync has led to one, when a version goes live, or by hand. Each run keeps its version, its data date, counts by band and every score with its reasons.
  - A new client that another system sends (13.1) is scored with everyone else until a copy of the source has them. From then on the copy counts, and what was sent is dropped. An Owner or Admin can also discard them (FR-184).
- **FR-90** Clients are ranked by value at risk, not by chance alone. A record with no money mapped is ranked by chance, below those with one.
- **FR-91** A file of records can be checked, scored and copied back with chance, band, main reasons and version added. Rows with errors are listed with their reason, and the rest are scored.
  - Up to 100,000 rows, or 256 MB. Columns are told by their names, as in the main table or as its source calls them now, whatever their capitals. Of several sheets it takes the one with the most known columns, and says which. The page says which columns are missing, which were not used, and where the order of day and month had to be assumed.
  - A file says nothing about other tables, so facts about them are unknown.
  - The rows are scored and not kept as clients. No webhook is called about them. The file is deleted once it has been read, and its rows and scores after 7 days, or at once if somebody says so.
  - What another system sends together (13.1) is on the same page and follows the same rules, but can bring its related rows.
- **FR-92** Changes since the last run are shown in points, only between runs of the same version. When the version changed, the page says so instead of showing a misleading jump.

#### What revenue to expect

- **FR-143** The forecast adds up monthly fees multiplied by the chance of still being there, for each of the next six months. It covers today's clients only. New sales, price changes and early renewals are not in it, and the page says so.
- **FR-144** The likely range covers two things: luck in who leaves, and how far this version's past forecasts of the same window missed by more than luck, never taken as less than 10%. Test windows that overlap say the same thing twice, so with few that do not the range is wider. It should hold the truth 8 times in 10. The page lists the clients who move the forecast most, and shows how earlier forecasts compared with what happened. When one client brings in 30% of the money or more, no range is right for both outcomes: the page warns, names the client, and gives two figures, one if they stay and one if they leave. When another client brings in as much of the rest, it is named as well. Without dates, a money column or learned windows, it says which is missing and where to fix it.

### 9.4 Actions

- **FR-93** An action has a client, a type (Call the client, Book a service review, Offer an early renewal, Fix open service issues, Review the price), a note, an owner and a due date. It remembers the chance and version when it was made. While it is open it can be changed, or removed when it was a mistake. Nobody can save over a change that they have not seen.
- **FR-94** Finishing one asks what happened: stayed, left, or too early to say. It also asks for the day of the contact, which may be before the day somebody writes it down. That answer is a note. "Did it work?" uses the client's own data instead, because people remember their successes, and counts from the day of the contact. Finishing can be repeated to change either.
- **FR-95** Someone being contacted because of a score changes what happens next, which could mislead the next training. Finished actions are recorded against the reference dates, and the version page notes when more than 10% of its training rows had an action.

#### Did it work?

- **FR-145** Each finished contact is compared with up to three similar clients: scored in the same run by the same version, with a close chance, and not contacted by then. Both sides are checked on the same day, 14 days after the contact, and followed for the question's window from there. Everyone compared was still a client on that day, and nobody can have known by then that they would leave. When a client first has a leaving day in one copy of the data, people may have known since the copy before, and a contact from before the oldest copy is not counted. Hardly anybody calls a client who has given notice, so beside those any contact would seem to help. Someone contacted later still counts as not contacted, because leaving them out would remove clients who had stayed and flatter the result. A similar client with a slightly smaller chance counts for a little more, or calling the riskiest first would look as if it made them leave. One client who stands beside many contacts still counts as one client when the likely range is worked out.
- **FR-146** The page gives four answers and no others: contact is **linked to more that stayed**, **linked to more that left**, in the words of the question, **no clear difference**, or **too early to say**. The last is used under 30 contacts, or when under 10 are known to have left on the two sides together. The difference always has a likely range, and an answer is only given when the range does not cross zero. The ranges of the kinds of contact are wide enough for all of them to hold together. Looked at every month, luck gives an answer sooner or later, so emails and reports mention one only when two months in a row say the same. Contacts that could not be used are counted by reason. The words are "linked to", with one sentence on why this is not proof. When the main table is copied less than once a week, the page suggests copying more often, with a link to the source: between two copies nobody can tell when it became known that a client would leave, so a real difference is often missed. Nothing changes by itself.

#### One client over time

- **FR-147** A client's Timeline puts every dated row, score, contact and coming renewal in one list, newest first, under a chart of the last 12 months with one line for each kind. Filters choose the kinds. It shows only what the person may already see, and marks rows that were matched by name.

### 9.5 Monitoring and renewal

- **FR-96** **Did past scores come true?** Once a run is old enough for its window to have passed, its scores are compared with what happened: how many were expected, how many left, and how many marked high risk did.
- **FR-97** **Has the data changed?** Today's facts are compared with the training data by population stability index. Under 0.1 is **Steady**, 0.1 to 0.25 is **Shifting**, 0.25 and over is **Changed**. Blanks count as a group of their own, but not those from before a table began. With few records, now or in training, a change that luck alone could make is **Steady** too.
- **FR-98** Retraining rules: suggest a new version when a change score reaches 0.25, or when the live version is 90 days old. Both can be changed. A change score counts only once the live version is 30 days old: clients get older every month, and a version trained sooner would learn from nearly the same data. ChurnGrid may train the suggestion itself, and tells someone it is ready. It does so at most once in 30 days, with the methods of the live version, and never within a week of a training that failed, or within 30 days of one that somebody stopped. A suggestion is never put live by ChurnGrid. The checks run once a day after a scoring run, when another version goes live, and whenever someone asks.
- **FR-99** Comparing two versions shows what would change for today's records, what each relies on, and how each did in its test. If they were tested on different months, the page warns that small differences mean little, and offers to test the older one again on the newer months.

### 9.6 Data health

- **FR-148** Data health lists what is wrong with the data this question uses: a source that has stopped or is late, a table with nothing new for 45 days, rows matched to no client, blank or unreadable values, repeated clients, and rows that were left out because their ID is nearly that of an erased record (FR-176). The most useful fix comes first, by how much the live version leans on the facts affected and how many clients they affect. Each problem has one button that goes to where it is fixed, and a list of the clients concerned. Before there is a version, the order uses how many facts depend on it, and says so. It also suggests kinds of data not yet connected, without promising what they would add.

### 9.7 The digest and the report

- **FR-171** **Notifications.** People are told when a source stops, new spellings of names wait, training ends, a version waits for them or was decided on, scoring everyone did not finish, ChurnGrid paused a webhook, Jev reached its monthly limit or refused the key, erasing a record ended or did not finish, or a monthly report is ready or could not be made. When a mail server refuses somebody's address for good, the page Team and their own account say so. An email that comes back later goes to the sender's mailbox, and ChurnGrid does not see it. Only those whose role can do something about it are told, and of a finished report only those who were chosen (FR-160), once until it is put right. The bell on every page of a workspace holds them for 90 days. About two minutes later they also go by email, all that waits for a person in a workspace in one, unless it was read or put right by then. An email says in general what happened, names nobody and nothing, and links to the page. Everyone chooses in Your account which kinds they get by email, for each organisation.
- **FR-149** **Weekly digest.** Off until someone switches it on. Each manager gets their own riskiest clients, with the chance, the value at risk, what changed and two reasons. Managers are matched to people by name, and anyone unmatched is listed as getting nothing until someone chooses. Whoever gets the lists of two managers gets one email with both. It goes only to active members of the organisation, on a chosen day and time, and can be skipped when there is nothing to say. Everyone can stop theirs in Your account.
- **FR-159** The digest can show IDs instead of names. Its link needs a sign-in. ChurnGrid records who it was sent to and how many clients it listed, and does not keep the contents.
- **FR-160** **Monthly report.** Two pages: a summary in plain sentences, four headline figures, how the month went, who left and what their last score said, the ten highest values at risk, the forecast, whether contact worked and whether past scores came true. Rules:
  - It is made by hand for any of the last 12 months with a scoring run at most 45 days before its end, or on the 2nd of each month at 08:00. When the data has not been copied since the month ended, it waits for a copy, until the 10th at the latest. Whoever may make one can stop it.
  - Everybody who left is counted, and the ten who paid the most are listed. A comparison names the day it compares with, and counts that day from the chance at which high risk begins now. After a new version there is none.
  - The forecast is the newest one, and says its day. With one very large client it gives two figures in place of the chart, one if they stay and one if they leave (FR-144).
  - "Did it work?" gives an answer only when two months in a row say the same. Until then the report says that there is none yet.
  - It can show IDs instead of names.
  - The people chosen are told by a notification (FR-171) with a link, and never get the file. The PDF is for board members without an account. Whoever may read the workspace can download it, and the audit trail says so.
  - The PDF follows PDF/UA: a title, the language, headings, tables with headers, and the chart in words, so that a screen reader can read it aloud.
  - A question answered by a yes or no without a day has no monthly report, because nobody can say in which month somebody left.
- **FR-161** A report never changes once made, and has a fingerprint, printed on every page. Its data and its PDF are kept, and the same data always gives the same PDF. The only exception is erasure (FR-153), which removes the record from the lists and from the figures beside them, leaves out a forecast that was mostly about it and a comparison with a day on which it may have been at high risk, makes the PDF and the fingerprint again and says so on the report. The totals still count a record that no list named. A PDF that somebody has saved stays as it is, and the page says so before anyone confirms an erasure.

---

## 10. Versions, history and audit

### 10.1 What is versioned

| Thing | New version when | Tied to |
|---|---|---|
| Copy | A sync brings different rows | Source, shape |
| Shape | Columns change and someone settles it | Source |
| Question | Its words or how far ahead it looks change | – |
| Risk bands | Either line moves | Question |
| Data map | Saved | Shapes in use |
| Recipe | Saved | Data map version |
| Dataset | A training starts | Copies, map, recipe, question |
| Model version | A training finishes | Dataset, method, seed, engine version |
| Retraining rules | Saved | Question |
| Scoring run and score | Made | Model version, copies, data date |
| Monthly report | Made | Scoring runs, model version, month |

- **FR-100** Nothing is edited in place. Every version has a number, a time, a person, a note and a fingerprint.
- **FR-101** From any score a person can walk back: score → version → dataset → recipe → data map → copies. The same chain is on History and on each version's "Where it came from" tab.
- **FR-102** Any two versions of a setting can be compared. Restoring an old one makes a new version with the old contents, so the record stays complete.

### 10.2 Going live and going back

A version is in one of four stages.

| Stage | Shown as | Can become |
|---|---|---|
| `candidate` | Not live | Waiting, or Live |
| `waiting` | Waiting for approval | Live, or Not live (refused or withdrawn) |
| `live` | Live. One for each question at most | Was live |
| `retired` | Was live | Waiting, or Live again (rolling back) |

- **FR-103** Putting a version live needs a written reason of at least 8 characters. The reason is kept with the version. The audit entry says that there is one, because a person may name a client in it (FR-112). The dialog shows what it replaces, how both did, and any low-confidence or different-months warning.
- **FR-104** With second approval on, it waits. A different person who has `promote` approves or refuses with a note. The person who asked can withdraw it.
- **FR-105** The switch is a single database change, so every new score uses either the old version or the new one, never a mix. By default everyone is scored again straight away.
- **FR-106** Rolling back is the same action on a version that "Was live": reason, audit entry, and approval if switched on. It takes effect at once because the old bundle, map and recipe are all kept.
- **FR-107** Old scores keep the version that made them. They are never recalculated.
- **FR-183** **A version that nobody could test.** One that reads "Too few to judge" can go live, with a clear warning.
  - Whoever puts it live, or goes back to it, confirms in a box of its own, beside the written reason, that nobody could test it. Without that it is refused, whatever sends the request. The audit entry says that it was confirmed.
  - With second approval on, the second person is told as well: in short in the notification and its email, and in full where they approve.
  - Wherever somebody may act on a score without having seen the page of the version, one sentence says so: "Version 3 is untested: too few clients that left were in its test to say how good its scores are." Where several versions are meant, it names them all. It is the same everywhere, in the words of the question, once on a page and not on each row. These places are Overview, Clients, one client, Actions, Score one, a scoring run, a scored file, Revenue forecast, the weekly digest and the monthly report. It is calm, because the version is untested and not wrong.
  - Other systems get a field: `model_tested` in the public API and in webhooks, a column of the same name in every CSV, and `churngrid_model_tested` in HubSpot.
  - It goes by the version that made the scores that are shown. So it ends by itself once a judged version is live and has scored everyone, and older scores keep it.

### 10.3 Audit trail

- **FR-108** Two trails: one for the organisation (people, sign-in, SSO, SCIM, security rules, workspaces) and one for each workspace (everything else). Each entry has a number, time, type, actor, route (Console, API, HubSpot, SCIM, Schedule), address, question, plain sentence, reference and detail with before and after.
- **FR-109** Entries can be added, never changed or removed. Each holds the fingerprint of the one before, so a change anywhere breaks the chain from there on. "Check the chain" works out every fingerprint again and names the first entry that does not fit.
- **FR-110** The newest fingerprint of each chain is written every hour to storage that nobody, including ChurnGrid's operators, can change until it expires. Each time, the chains are first compared with the copy before, and a difference raises an alert. "Check the chain" compares with the last two days of copies too. Someone with full control of the database still cannot rewrite history unnoticed.
- **FR-111** Reading matters too: opening a client's record, exporting data and copying the audit trail are recorded. So is every refused attempt.
- **FR-112** An entry never holds personal details beyond the actor and a record's ID. When entries reach the end of their retention, the oldest are removed and a signed marker with the fingerprint of the last one keeps the rest checkable. No entry goes before it is 12 months old, and none of a trail that does not fit, because that is evidence. The trail says so instead. The trail of an organisation is kept for 84 months, because the setting belongs to a workspace.

Entry types: `signin.ok`, `signin.failed`, `password.changed`, `mfa.*`, `session.ended`, `security.changed`, `sso.*`, `scim.*`, `member.*`, `org.*`, `workspace.*`, `goal.*`, `bands.saved`, `source.*`, `map.saved`, `map.names`, `recipe.saved`, `leak.removed`, `jev.question`, `connection.*`, `hubspot.*`, `model.started`, `model.trained`, `model.failed`, `model.cancelled`, `model.requested`, `model.approved`, `model.refused`, `model.withdrawn`, `model.live`, `model.checked`, `policy.saved`, `scores.run`, `scores.file`, `scores.copied`, `score.single`, `record.viewed`, `action.*`, `digest.*`, `report.*`, `key.*`, `hook.*`, `privacy.retention`, `privacy.exported`, `privacy.erased`, `privacy.let_in`, `privacy.discarded`, `audit.copied`, `audit.checked`, `access.denied`.

---

## 11. Architecture

### 11.1 The parts

```mermaid
flowchart TB
  subgraph outside[Outside]
    person[Person in a browser]
    dev[Customer system]
    hs[HubSpot]
    src[(Customer databases and buckets)]
    ext[Companies House and Jev]
  end
  subgraph edge[Edge network]
    proxy[Reverse proxy, TLS]
    console[Console, Next.js]
    api[API, TypeScript]
  end
  subgraph inner[Internal network, no way out]
    worker[Worker, TypeScript]
    engine[Engine, Python]
    pg[(PostgreSQL)]
    store[(Object storage)]
  end
  subgraph guarded[Guarded network]
    ingest[Reader, Python]
    egress[Outbound guard]
  end
  person --> proxy
  dev --> proxy
  hs --> proxy
  proxy --> console --> api
  proxy --> api
  api --> pg
  api --> engine
  worker --> pg
  worker --> engine
  worker --> ingest
  engine --> store
  ingest --> store
  ingest --> egress
  egress --> src
  egress --> ext
  egress --> hs
```

| Part | Does | Holds secrets | Can reach the internet |
|---|---|---|---|
| **Console** (Next.js, React) | Draws the screens. Calls only the API | No | No |
| **API** (TypeScript) | Sign-in, permissions, tenancy, versions, audit, public API, HubSpot endpoint | Can unseal, for one job at a time | Only through the guard |
| **Worker** (TypeScript) | Runs jobs from the queue, gives work to the engine, sends webhooks and email, asks Companies House and Jev | As API | Only through the guard |
| **Reader** (Python) | Opens untrusted files, reads customer sources | Receives one credential for one job, in memory | Only through the guard |
| **Engine** (Python) | Prepares, trains, scores, forecasts, explains, measures drift | No | Never |
| **Outbound guard** | Checks every address, pins it, connects | No | Yes. It is the only part that can |
| **PostgreSQL** | Accounts, settings, versions, scores, audit, queue | Sealed values only | No |
| **Object storage** | Copies, datasets, model bundles, all encrypted | – | No |

The reader and the engine are separate programs in separate images. The reader handles hostile input, so it must never see a model or another tenant's data. The engine must never have a way out.

### 11.2 How one score is made

1. The API checks the key, permission, rate and shape of the request.
2. In one tenant-bound transaction it reads the live version, its map and recipe versions, and the record's newer changes.
3. It calls the engine with the bundle's address and fingerprint, the record's rows and the reference date. The engine keeps recently used bundles in memory, by organisation and fingerprint.
4. The engine runs `prepare` for one pair, scores it, explains it and answers.
5. The API stores the score, adds the audit entry and replies.

Copies are split into up to 256 parts by a hash of the record ID, and fewer for a small table, so fetching one record's related rows reads one small part of each table and not the whole of it.

### 11.3 How a long job runs

Jobs are rows in PostgreSQL, in a table of our own. Each carries the tenant, an idempotency key and references to versions, never data or secrets. The worker binds the tenant, starts the engine in a child process with memory and time limits, passes on progress and records the result. A job lost with its machine is picked up again from its last finished stage. One organisation cannot use more than its share of the queue.

### 11.4 Repository

One public repository with three folders (D22). The app and the engine stay apart because they use different languages and run in separate networks.

| Folder | Holds |
|---|---|
| `churngrid-plan` | This plan and the prototype |
| `churngrid-app` | Console, API, worker, outbound guard, reader, connectors, contract, HubSpot app |
| `churngrid-engine` | Preparation, training, timing, forecast, reasons, drift |

```text
churngrid-app/
├── apps/
│   ├── console/            Next.js: screens only
│   └── api/                HTTP API, HubSpot endpoint, SCIM, worker entry point
├── packages/
│   ├── contract/           zod schemas, permissions, words, error types → JSON Schema → Python
│   ├── db/                 Drizzle schema, migrations, withTenant
│   ├── auth/               Accounts, sessions, second step, SAML, SCIM, step-up
│   ├── vault/              sealed values and key providers
│   ├── ledger/             audit chain
│   ├── egress/             outbound guard and client
│   ├── storage/            encrypted object storage
│   ├── ui/                 design tokens and every control in 4.5
│   └── testing/            tenants, sample companies, isolation suite
├── python/
│   ├── contract/           generated from packages/contract, never edited
│   ├── reader/             connectors, file readers, profile, shape comparison
│   └── service/            what the reader and the engine share: job tokens, encrypted files, private HTTP
├── hubspot-app/            hsproject.json and the workflow action
├── infra/                  compose files, database set-up, network rules, backups
└── docs/                   conventions, threat model, runbooks

churngrid-engine/
├── churngrid_engine/
│   ├── prepare/            the one function, one file for each kind of step
│   ├── models/             train, timing, forecast, calibrate, explain, bundle, drift
│   ├── impact/             "Did it work?"
│   └── serve/              private HTTP: score, jobs, health
└── tests/
```

The two meet at one place: the contract package, which `churngrid-engine` installs from the folder beside it, and an engine address in the app's settings. The app asks an engine what it can do, and a screen whose part is missing says so.

Boundaries checked in CI: only `packages/db` opens a database connection; only `packages/vault` unseals; only `packages/egress` makes outside calls; the engine imports nothing from the reader; nothing here holds a secret, a personal detail or a private address; nothing imports `pickle`, `joblib`, `dill` or `cloudpickle`.

### 11.5 Main choices of library

| For | Choice |
|---|---|
| Console | Next.js, React, the prototype's own style sheet, components matching the prototype, charts drawn as SVG |
| API | Node, Hono, zod, Drizzle, pino |
| Sign-in | Our own accounts and sessions, `@simplewebauthn/server`, `@node-saml/node-saml`, `openid-client`, our own SCIM |
| Engine | Python 3.14, Polars, DuckDB, PyArrow, XGBoost, Pydantic, FastAPI |
| Reader | Python 3.14, PyArrow, and Python's own zip and XML parsers for XLSX, read as a stream |
| Database drivers | `pg8000`, `PyMySQL`, `python-tds` |
| Tests | Vitest, Playwright, axe, pytest, Hypothesis, and a few small servers in Docker that every test shares |

Exact versions are pinned when each is added. Task T0.1 checks they are current and maintained.

---

## 12. Data model

Every tenant table has `org_id`, and `workspace_id` where it belongs to a workspace. Every one has row-level security enabled **and forced** (SEC-1). IDs are typed and random, such as `mv_01J…`.

| Table | Holds |
|---|---|
| `organisations`, `workspaces` | Names, region, sign-in rules, second-approval switch, retention |
| `users`, `sign_ups`, `links`, `mails`, `tries`, `sessions`, `authenticators`, `recovery_codes`, `trusted_devices`, `passkeys`, `challenges` | Identity. Not tenant tables. Read only by `packages/auth` |
| `members`, `invitations` | Who belongs, with which role, and where it came from (invited, SSO, SCIM) |
| `sso_connections`, `domains`, `scim_tokens`, `scim_groups`, `scim_group_members` | Company sign-on and directory |
| `sign_ons` | Company sign-ins that have been sent to the provider and not come back: ten minutes, used once |
| `sealed_values` | Encrypted credentials: ciphertext, nonce, tag, key version |
| `org_keys` | Each organisation's data key, wrapped by the installation's key |
| `goals` | One row for each question |
| `setting_versions` | Question wording, bands, map, recipe and policy versions: kind, number, body, note, fingerprint, author. The highest number of a kind is the one in use |
| `setting_drafts` | One draft of a map and one of a recipe for each question, whoever is working on it |
| `match_counts`, `name_guesses` | How many rows of a joined table find their record, counted for the newest copies, and which records a name might be. Worked out again when either changes |
| `name_links` | Matches by name: the main table, ID, joined table and column it was decided for, exact spelling, record ID or "not a match", who, when, and the map versions it belongs to |
| `sources`, `source_tables`, `schema_versions` | Where data comes from, and its shapes |
| `snapshots` | Copies: source, number, rows, fingerprint, address in storage, shape |
| `record_changes` | Records sent through the API: only the values that were sent. The next copy that has the record deletes them |
| `datasets` | Address, fingerprint, rows, outcomes, and the versions used |
| `model_versions` | Number, method, stage, results, bundle address and fingerprint, dataset, engine version |
| `data_checks` | What was last found when the data was checked for a question |
| `promotions` | Each request, approval, refusal, go-live and rollback, with reasons |
| `runs` | Scoring runs: version, data date, counts by band, value at risk, what each fact is called, and which files belong to it |
| `scores` | One row for each record in each run, with chance, band, value and its strongest reasons. Split by month. Every reason is in the file of the run |
| `single_scores` | Scores asked for one at a time, with route and time taken, and whether its values were sent. Split by month |
| `batches` | Files of records, and records sent together: how many, how it ended and when they are deleted. The records and their scores are in storage |
| `retries` | Fingerprints of requests with an `Idempotency-Key`, and what each made. Kept for 24 hours |
| `actions` | Follow-ups, the score each was made for, the day of the contact and what happened |
| `watches` | For each question the last forecast, change check, look at past scores and "Did it work?", with the run and version it was about |
| `digests`, `digest_people`, `digest_sends` | Weekly digest settings, which person gets which manager's list, and what was sent to whom. No contents |
| `reports`, `report_settings`, `report_people` | Monthly reports: number, month, version, fingerprint, who made it, what it said about contact, and when a record was erased from it. How they are made, and who is told |
| `api_keys`, `webhooks`, `webhook_calls` | Outside access. Keys as hashes, secrets and addresses sealed |
| `hubspot_connections`, `hubspot_maps`, `hubspot_calls` | HubSpot account, record type to question, and log |
| `approval_trips` | Somebody on their way to approve ChurnGrid in an accounting system or at Google, for half an hour. The approval itself is a row of `connections`: company or sheet, sealed tokens, when it is looked at next |
| `outside_services`, `jev_answers`, `jev_spend`, `company_answers` | Jev and Companies House: sealed key, limit, spend and kept answers |
| `ledger_entries`, `ledger_heads` | The audit chains |
| `record_requests` | Requests to export or erase a record. Whom it was about, and which IDs somebody said mean it, are there until it is done, then only a reference and counts |
| `suppressed_ids` | Keyed hashes of IDs that must not come back, and of those that look like one and are somebody else |
| `privacy_rules`, `ledger_starts`, `old_copies` | How long things are kept, where a shortened audit chain begins, and files that still have to go |
| `notifications`, `idempotency_keys`, `jobs` | Housekeeping |
| `programs` | What the worker and the backups last said about themselves: release, when, and for the backups how they went. Not a tenant table, and it says nothing about any organisation |
| `notes_waiting`, `notes_kept` | What still has to be written down outside the database so that a restore cannot undo it, and how far that has come. Only the worker reads them |
| `came_back` | What a restore brought back, until an Owner has decided about it |

Rules in the database, not only in code:

- One live version for each question: a unique partial index on `model_versions (goal_id) where stage = 'live'`.
- `setting_versions`, `snapshots`, `datasets` and `ledger_entries` refuse updates and deletes from the application's role. Erasure and retention use a separate role with its own audit entry.
- `promotions.decided_by <> promotions.requested_by`, as a check constraint.
- Names never sit inside a map version's body. It holds a fingerprint of its set of `name_links`, so a name can be erased and the version's own fingerprint stays true.

### Object storage

```text
org/{org_id}/ws/{workspace_id}/snapshots/{snapshot_id}/{table}/part-{000..255}.parquet
org/{org_id}/ws/{workspace_id}/datasets/{dataset_id}/rows.parquet
org/{org_id}/ws/{workspace_id}/models/{model_version_id}/{manifest,model}.json
org/{org_id}/ws/{workspace_id}/models/{model_version_id}/within-{30,60,90,180}.json
org/{org_id}/ws/{workspace_id}/runs/{run_id}/scores.parquet              every reason of every record
org/{org_id}/ws/{workspace_id}/runs/{run_id}/rows-{table_id}.parquet      each record's own rows, of the newest run only
org/{org_id}/ws/{workspace_id}/batches/{batch_id}/{records.jsonl,scores.parquet,scores.csv}   deleted after 7 days
org/{org_id}/ws/{workspace_id}/reports/{report_id}/{report.json,report.pdf}
org/{org_id}/ws/{workspace_id}/uploads/{upload_id}       deleted after 24 hours
```

Every object is encrypted by ChurnGrid with the organisation's own key before it is written, on top of whatever the storage provider does. Destroying that key makes all of an organisation's files unreadable, including in backups.

---

## 13. API

### 13.1 Public API

Base address: the installation's own address, which is `https://api.churngrid.example` when it is hosted. A key goes in `Authorization: Bearer cg_…` and works in one workspace only.

| Method | Path | Does | Needs |
|---|---|---|---|
| GET | `/v1/key` | What this key can do, and when it ends | Any key |
| POST | `/v1/goals/{goal}/scores` | Score one record now, with reasons | `scores:write` |
| POST | `/v1/goals/{goal}/batches` | Score up to 100,000 records that are sent, in the background. Answers 202 with a `batch_id` | `scores:write` |
| GET | `/v1/goals/{goal}/batches/{batch}` | How far a batch is, and its scores in the order they were sent | `scores:read` |
| GET | `/v1/goals/{goal}/scores/{record_id}` | The latest score for a record | `scores:read` |
| GET | `/v1/goals/{goal}/runs` | Scoring runs, newest first | `scores:read` |
| GET | `/v1/goals/{goal}/runs/{run}/scores` | All records in one run, the highest value at risk first. `latest` stands for the newest run, and `?became_high=true` gives only those who were not at high risk before | `scores:read` |
| PUT | `/v1/tables/{table}/records/{id}` | Add or change one record | `records:write` |
| GET | `/v1/goals/{goal}/models` | Versions and their test results | `models:read` |

Ask for a score by ID:

```bash
curl https://api.churngrid.example/v1/goals/clients-who-may-leave/scores \
  -H "Authorization: Bearer $CHURNGRID_KEY" \
  -H "Idempotency-Key: 5f0c2f7e-crm-C-1002" \
  -H "Content-Type: application/json" \
  -d '{"record_id": "C-1002"}'
```

Or send a record ChurnGrid has never seen:

```json
{
  "record": { "client_name": "Fernhill Facilities", "sector": "Property", "employees": 85, "start_date": "2024-02-01", "contract_months": 12, "monthly_fee": 1450 },
  "related": { "tickets": [{ "opened_on": "2026-12-02", "priority": "High", "hours": 6.5, "satisfaction": 2 }] }
}
```

A table that is left out of `related` has no rows. One that is sent as `null` could not be matched, so its facts are unknown (FR-119). A request can be up to 1 MB.

The answer has the same shape either way:

```json
{
  "score_id": "scr_01JG0V7Q5M",
  "run_id": null,
  "record_id": "C-1002",
  "at": "2026-12-28T09:12:03.518Z",
  "model_version": 2,
  "model_tested": true,
  "recipe_version": 2,
  "data_up_to": "2026-12-26",
  "probability": 0.0377,
  "band": "low",
  "chances": { "30": 0.0055, "60": 0.0169, "90": 0.0377, "180": 0.0493 },
  "starting_point": 0.0567,
  "value_at_risk": { "amount": 1425, "currency": "GBP" },
  "reasons": [
    { "fact": "to_renewal", "label": "Months to renewal", "value": 26.68, "points": -1.85 },
    { "fact": "fee_ratio", "label": "Fee per employee", "value": 38.89, "points": 1.02 }
  ],
  "warnings": [],
  "took_ms": 26
}
```

Many records are sent together as lines of JSON (`application/x-ndjson`), one record with its related rows on each, up to 1 MB for one line and 256 MB in all:

```json
{"record": {"client_id": "NEW-1", "monthly_fee": 480}}
{"record": {"client_id": "NEW-2", "monthly_fee": 1450}, "related": {"tickets": []}}
```

Here every record needs an ID, and an ID can come only once. A line with a problem is listed with it, and the others are scored. If no line can be used, the whole request is refused with the problems of the first few. The answers are kept for 7 days, and none of them counts as the latest score of a record. Ten batches can wait in one workspace, and 500 are kept. They are scored with the version that is live when their turn comes.

What has changed since the last copy can be sent for one record of a question's main table, by the names of its columns:

```json
{"record": {"monthly_fee": 1450, "support_plan": "Premium"}}
```

Columns that are left out stay as they are, and `null` says that a value is not known. It counts at once when a known record is scored by its ID, and for everyone in the next scoring run, where new records are scored too. The copies themselves never change (FR-44), and training never uses what was sent, because no copy could show it later. Rows of other tables come with their source.

The source has the last word about every record it knows: a copy that is asked for later replaces what was sent before it, so the source has to be changed as well. A record is known when the new copy or the one before it has its ID, in whatever way that is written (FR-114), or when it had been scored already when this was sent about it for the first time. What is sent about one that has left the source therefore goes with the next copy.

A new record stays until a copy has it. Whatever is sent about it before that adds to what was sent earlier. When a copy has the same ID written in another way, everything that was sent is dropped, or one client would be scored as two. A record that never arrives in a copy is dropped once nothing was sent about it for as long as single scores are kept (FR-151), and everyone is scored again without it. Up to 5,000 records of a table can wait. New ones take half of the places at most, so there is always room for changes to the others.

The latest score of a record has this shape too. When it comes from a scoring run, `run_id` names the run, `score_id` is null and `took_ms` is left out. Values that somebody sent about a record are scored and kept, but they only count as its latest score while ChurnGrid knows nothing else about it.

- **FR-120** The five strongest reasons are sent. `?reasons=all` sends every one, and together with `starting_point` they add up to `probability`, but for rounding. `chances` holds the chance within each window the version learned, and is left out if it learned none. `model_tested` is false when nobody could test the version (FR-183).
- **FR-121** An `Idempotency-Key` makes a retry safe for 24 hours: the same key and request give the same answer, and the same key with a different request gives 409.
- **FR-122** Lists use a cursor and return at most 200 at a time.
- **FR-123** Everything within `/v1` only gains fields. A breaking change gets a new version, and the old one runs for 12 months.
- **FR-124** The OpenAPI description is generated from the contract, and the Guide and Try it pages are built from it. It is at `/v1/openapi.json`, which needs no key.

Errors all have one shape (RFC 9457, `application/problem+json`):

```json
{
  "type": "https://docs.churngrid.example/problems/the-record-has-problems",
  "title": "The record has problems",
  "status": 422,
  "detail": "Fix the fields listed and send it again.",
  "errors": [{ "field": "monthly_fee", "message": "Enter a number." }]
}
```

| Status | Means |
|---|---|
| 401 | Missing, wrong, expired or revoked key |
| 403 | The key does not have this permission |
| 404 | Not in this workspace. The same answer whether or not it exists elsewhere |
| 409 | No version is ready to answer yet, as in the minutes after one goes live for the first time, or a reused idempotency key |
| 413 | Too much was sent at once |
| 422 | A field is wrong. Each is listed |
| 429 | Over 600 requests a minute. `Retry-After` says how long to wait |

### 13.2 API keys

- **FR-125** Keys look like `cg_` and 32 random bytes. Only a SHA-256 hash and the first 12 characters are stored. The key is shown once. A plain hash is enough because the key is random, not chosen by a person.
- **FR-126** Each key has a name, the permissions it needs, an expiry (30 days, 90 days or one year) and an optional list of allowed addresses. The page shows when it was last used.
- **FR-127** Replacing a key keeps the old one working for 24 hours. Revoking stops it at once.

### 13.3 Webhooks

| Event | When |
|---|---|
| `score.high` | A record becomes high risk: one call for each scoring run, and one for a record scored by itself |
| `run.finished` | A scoring run finishes |
| `model.live` | A version goes live |
| `source.drift` | A source changes shape |
| `model.suggested` | A version that ChurnGrid suggests is trained |

A webhook has one address and any of these events. A workspace can have 20.

`score.high` is about records that were not at high risk in the run before. A scoring run sends one call for all of them, with how many there are and the address in the public API where the list is. If there are none it sends nothing. A record that is scored by itself is named by the ID of its score, and by its own if it was sent with one. After the first run that is everyone at high risk. Moving the line where high risk begins makes nobody newly high. One record that is scored by itself sends its own call, with its chance and main reason.

- **FR-128** Sent by HTTPS with `ChurnGrid-Event`, `ChurnGrid-Timestamp` and `ChurnGrid-Signature`, which is HMAC-SHA256 of `timestamp.body` with the webhook's own secret. Receivers should refuse anything over 5 minutes old. The Guide has checking code in Python and JavaScript.
- **FR-129** Tried again with growing waits for 24 hours. The webhook is paused, and someone is told, if nothing at all arrived there meanwhile: one call that fails alone may be the fault of the receiver's code. What waits while it is paused is not sent later. Addresses pass the outbound guard every time, not only when saved. Redirects are not followed.
- **FR-129a** The address is sealed like the secret (SEC-10), because what follows its host is often a secret too. People who may look after webhooks see it in the console, and the audit trail names only its host.

### 13.4 HubSpot

**What the customer sees.** They connect ChurnGrid from the HubSpot page, approve the listed permissions, and say which record type answers which question. In HubSpot's workflow builder a new action appears: **Send record for evaluation**, with one setting, the question.

**What happens.** HubSpot sends the record type and record ID. ChurnGrid checks the request, finds the workspace from the HubSpot account, pulls every field the live version needs, scores it, and gives the answer back to the workflow, where later steps can branch on it.

- **FR-130** ChurnGrid is a native HubSpot app using OAuth. Nobody copies a key. Tokens are sealed. Access tokens are renewed from their stated expiry, and a new refresh token replaces the old one whenever one arrives.
- **FR-131** Every request is checked before anything is read, and compared in constant time. HubSpot signs workflow actions with version 2 of its signature: the app's secret, method, address and body. That holds no time, so a copied request is stopped by FR-136. When a request carries version 3, which does hold the time, that one is checked and it may be no older than 5 minutes. A failure answers 401 before anything is looked up. It is counted in the installation's log and not in a customer's trail, because anybody can send one that names any account.
- **FR-132** The HubSpot account in the signed request decides the workspace, and nothing else in it can choose another. An account is connected to one workspace at a time, and the question must be one of that workspace.
- **FR-133** The mapping names the HubSpot property that holds the record's ID in ChurnGrid. If the question's data comes from HubSpot, that is the record ID and every mapped property is read fresh. If it comes from elsewhere, the ID is read from HubSpot and the rest comes from the connected sources.
- **FR-134** The action answers with `churngrid_chance`, `churngrid_risk`, `churngrid_main_reason`, `churngrid_value_at_risk`, `churngrid_model_version`, `churngrid_model_tested` and `churngrid_score_id`. If allowed, the same values are saved on the record, in properties ChurnGrid creates. It never writes to any other property.
- **FR-135** If the answer is ready within 2 seconds it is given straight away. If not, ChurnGrid replies that the action is waiting, with an expiry of one hour, and finishes it through HubSpot's callback. The workflow is never left waiting for ever.
- **FR-136** A repeat of the same callback ID gives the same answer without scoring again, for four days: HubSpot tries again for three. After that a repeat is refused. The callback ID is taken before scoring starts, and is kept.
- **FR-137** A record that cannot be scored (no live version, not found, invalid fields) lets the workflow carry on, with `churngrid_risk` empty and the reason in ChurnGrid's log.
- **FR-138** Disconnecting deletes the tokens and stops the action. So does removing the app in HubSpot.

**HubSpot as a source.** Companies, contacts, deals and tickets are copied like the tables of a database (6.1), through the connection that the workspace has already. Contacts, deals and tickets say which company they belong to. Only an Owner or Admin can connect HubSpot, but whoever may add sources can then copy its records, and the page says so before it is connected. HubSpot has no permission that only reads and still lets the app keep properties of its own. So the access that the reader is lent could also change records. It ends after 30 minutes, and the guard lets it go to HubSpot only.

The action's definition, as in the prototype. An app has one for every account, so it names all four record types. Shortened here to two of the seven answers:

```json
{
  "uid": "send_record_for_evaluation",
  "type": "workflow-action",
  "config": {
    "actionUrl": "https://churngrid.example/api/hubspot/evaluate",
    "isPublished": true,
    "supportedClients": [{ "client": "WORKFLOWS" }],
    "objectTypes": ["0-1", "0-2", "0-3", "0-5"],
    "inputFields": [{
      "typeDefinition": {
        "name": "question", "type": "enumeration", "fieldType": "select",
        "optionsUrl": "https://churngrid.example/api/hubspot/questions"
      },
      "supportedValueTypes": ["STATIC_VALUE"],
      "isRequired": true
    }],
    "outputFields": [
      { "typeDefinition": { "name": "churngrid_chance", "type": "number", "fieldType": "number" } },
      { "typeDefinition": { "name": "churngrid_risk", "type": "enumeration", "fieldType": "select" } }
    ],
    "labels": { "en": {
      "actionName": "Send record for evaluation",
      "appDisplayName": "ChurnGrid",
      "actionDescription": "Scores this record and says why",
      "actionCardContent": "Question: {{question}}",
      "inputFieldLabels": { "question": "Question" },
      "outputFieldLabels": { "churngrid_chance": "Chance", "churngrid_risk": "Risk" }
    } }
  }
}
```

### 13.5 Private APIs

**Console to API.** Same process, same permission checks, cookie session with CSRF protection, not documented for outside use.

**API to engine.** Private network, job token signed for one job and valid for 5 minutes (a long job renews it).

| Path | Role | Does |
|---|---|---|
| `POST /ingest/test`, `/ingest/tables`, `/ingest/copy`, `/ingest/parse` | Ingest | Test a source, list tables, make a copy, read a file |
| `POST /match/ids`, `/match/names` | Ingest | Suggest join columns and match rates, and likely names |
| `POST /model/check`, `/model/train` | Model | Readiness and leak checks, training |
| `POST /model/score`, `/model/score-many` | Model | One record, or a run |
| `POST /model/drift`, `/model/effects` | Model | Monitoring, and how one fact changes scores |

---

## 14. Security and threat model

### 14.1 Controls

**Tenants**

- **SEC-1** Row-level security is enabled and forced on every tenant table, on `org_id` and `workspace_id`. The application's role does not own tables and cannot bypass it. Migrations use a separate role.
- **SEC-2** All queries go through `withTenant`, which sets the tenant for one transaction. Outside it, every tenant table looks empty.
- **SEC-3** Storage paths are built only by `packages/storage` from the bound tenant, never from input. Each organisation's files are encrypted with its own key, so a path mistake gives unreadable bytes.
- **SEC-4** Job payloads carry the tenant, and the worker binds it before doing anything else. Memory caches are keyed by organisation and fingerprint. Logs and traces carry tenant IDs and never row contents.
- **SEC-5** The isolation suite tries every route, job, file path, cache and export as another tenant, on every pull request. A new tenant table without a policy fails the build.

**Secrets**

- **SEC-10** Credentials are sealed with AES-256-GCM using the organisation's data key, with the tenant and purpose as authenticated data. The data key is wrapped by the installation's key: a local file for self-hosting, or AWS KMS, Google Cloud KMS, Azure Key Vault or Vault Transit. Changing the installation's key re-wraps data keys without touching contents.
- **SEC-11** API keys, SCIM tokens, recovery codes, invitation links and session tokens are stored only as hashes and compared in constant time.
- **SEC-12** Secrets never appear in logs, errors, job payloads, URLs or the audit trail. Log redaction is tested with planted secrets.

**The way in**

- **SEC-15** TLS 1.2 or newer, HSTS, a content policy with nonces and no inline script, `frame-ancestors 'none'`, cookies that are `Secure`, `HttpOnly` and `SameSite=Lax` (`None` only for a company sign-on that is under way), and CSRF tokens on every change.
- **SEC-16** Permissions are checked on the server from the matrix in 5.2 for every action. A test calls every route as every role and compares the results with the matrix.
- **SEC-17** Rate limits by account, key and address. Size limits on every request body. The address is what the front door saw itself. It believes what another proxy says about a visitor only if the installation names that proxy, and it names none unless somebody sets it.

**The way out**

- **SEC-20** Every outside connection goes through the guard: customer databases, S3 endpoints, links, webhooks, HubSpot, Google, Companies House, Jev, and a company's identity provider and text records. No other container has a route out.
- **SEC-21** The guard looks the name up itself, checks **every** address it gets, and connects to one it checked, so a name that changes its answer a moment later gains nothing. It refuses private, loopback, link-local, shared, multicast, reserved and cloud metadata ranges in IPv4 and IPv6, including IPv4 written inside IPv6. Redirects are refused. The one exception is a link to a file (FR-179): up to five are followed, each only to another `https` address that the guard checks like the first, and nothing that was sent to one is taken along to the next. Self-hosted installations can allow named private ranges in their own configuration, never through the console.
- **SEC-22** A database port must be 1024 or higher. Web, mail and remote-login ports are refused.

**Untrusted content**

- **SEC-23** Files are parsed in the reader, in a fresh process with no network, read-only disk, dropped privileges, a system-call filter, and memory and time limits. The limits in 6.2 are checked before unpacking.
- **SEC-24** Cells beginning `=`, `+`, `-`, `@`, tab or carriage return get a leading apostrophe in every CSV or XLSX that ChurnGrid writes. Plain negative numbers are left alone.
- **SEC-25** Customer text is always written to pages as text, never as HTML.

- **SEC-26** Customer text goes into emails and PDFs as text only: no HTML from data, no links made from data, line breaks removed from subjects. An email's only link is ChurnGrid's own address. The PDF writer embeds no scripts, forms or outside files.

**Models**

- **SEC-30** Model files are JSON. The engine has no code that can open a pickle, and CI refuses one in any form, including inside a dependency's cache.
- **SEC-31** Only bundles written by ChurnGrid can be loaded. There is no way to upload a model. The fingerprint is checked before the bundle is parsed, and the manifest is validated against a strict schema with limits on tree count, depth and size.
- **SEC-32** Training runs in a child process with memory and time limits, in a container with no network.

**Supply and operation**

- **SEC-35** Pinned dependencies with hashes, automatic updates reviewed by a person, vulnerability and secret scanning on every pull request, a software bill of materials, signed images, and containers that run without root on a read-only disk.
- **SEC-36** The hosted service gives operators no standing access to customer data. Emergency access needs a reason and a second person, ends by itself, and appears in the customer's own audit trail.

### 14.2 Threat model

What is worth protecting: customer rows, source credentials, model bundles, the audit chain, and the scores people act on. Each threat has a test that shows the control works.

| # | Threat | Control | Test | What is left |
|---|---|---|---|---|
| **T-1** | Someone enters an internal address as a database host to reach ChurnGrid's own servers (SSRF), or a link that leads on to one | SEC-20 to 22. Networks give the engine no other route | Unsafe-address table of over 100 forms, including names whose answer changes, and a link that leads on to each kind | A public address that belongs to a third party. Limited by five tries and the connection log |
| **T-2** | A customer database that answers with hostile data to attack the driver | Reader has no other tenant's data, no model and no long-lived secret. Limits on row and field size | Fake server that sends oversized and malformed replies | A fault in a driver, contained to one job |
| **T-3** | A malicious spreadsheet: zip bomb, entity attack, macro, endless formula | SEC-23, 6.2. Formulas are never worked out | A set of hostile files in CI | A new parser fault, contained by the sandbox |
| **T-4** | A cell that becomes a formula when an export is opened | SEC-24 | Round trip through every export | – |
| **T-5** | One tenant reads another's rows through a missed filter | SEC-1, 2, 5 | Isolation suite, plus queries with the filter removed on purpose | A fault in PostgreSQL itself |
| **T-6** | One tenant's files, cached model or queue job reaches another | SEC-3, 4. Per-organisation encryption | Swap paths, fingerprints and job tenants | – |
| **T-7** | Credentials stolen from the database or a backup | SEC-10. The wrapping key is kept elsewhere | Restore a backup without the key and show nothing opens | Someone with both. Limited by separate access |
| **T-8** | Credentials leak through logs or error text | SEC-12, FR-33 | Planted secrets searched for in all output | – |
| **T-9** | A swapped or altered model file runs code or gives false scores | SEC-30, 31, FR-79 | Pickle, altered JSON and oversized trees are all refused | Someone who can change both the database and storage. The audit chain shows the change |
| **T-10** | Poisoned data trains a biased model | Leak and drift checks, the simple-rule comparison, a person's decision to go live, one-step rollback | Planted columns | Slow, careful poisoning by someone trusted. Lineage shows where it came from |
| **T-11** | A forged or repeated HubSpot request | FR-131, 132, 136 | Forged, altered and repeated requests, and old ones with version 3 | HubSpot's own account being taken over, a leaked app secret until it is replaced, and a copied request showing the names of questions |
| **T-12** | A stolen API key | Hash only, one workspace, least permission, expiry, allowed addresses, last-used date, quick replacement | Each limit tested | Use until noticed. `score.single` entries show it |
| **T-13** | Guessing passwords or codes, or using a stolen session | FR-13 to 18. Sessions tied to a device, ended on role change | Automated attempts | Passkeys remove most of it |
| **T-14** | Text in a note tells Jev what to answer | Fixed question, typed answer, no tools, one note at a time. The answer is one fact among many | Notes with planted instructions | One client's fact can be nudged. Averages over many notes dampen it |
| **T-15** | Personal text sent to an outside service without agreement | Off by default, masking, organisation's own key, a plain notice, an audit entry | Masking tested on a planted set | Masking is not perfect, and the notice says so |
| **T-16** | SAML wrapping, replay or a response meant for someone else | FR-22 | Known attack documents | Provider being taken over |
| **T-17** | A directory token used to gain control | FR-25, 26. Never Owner, never touches Owners | Every SCIM call as an attacker | Suspending ordinary people, which is visible and reversible |
| **T-18** | An insider rewrites history | FR-109, 110 | Change a row directly, then check the chain | Up to an hour of newest entries |
| **T-19** | Someone works out personal facts from the model or many scores | Leaves of at least 12 rows, categories only with 10 or more records, rate limits, no raw rows in a bundle | Bundle searched for raw values | Low. Covered by erasure rules |
| **T-20** | One tenant uses up the machine | Limits by job, fair queue, rate limits | Two tenants under load | Slower jobs at peak |
| **T-21** | A compromised dependency | SEC-35. No way out from the engine | Planted package that calls home | Zero-day in the outer layer |
| **T-22** | Rows attached to the wrong client, by a careless match or by a name typed to look like another client's | FR-114 to 116. No match by name without a person, no guessing between two, every decision named and reversible | Tables with colliding IDs, look-alike names and shared names | A person approving in haste. The client page shows which spellings were matched |
| **T-23** | A digest reaches the wrong person, or is forwarded | FR-149, 159. Active members only, checked again as it is sent. Nobody gets the list of a name that two members have, also when one is suspended. IDs instead of names if chosen. The link needs a sign-in | Someone suspended between choosing and sending, two people with one name, hostile client names | What was in an email that was already sent. Somebody blocked only at the company sign-on, without a directory, stays active here until they are suspended |
| **T-24** | A stolen approval is used to read or change the books, or a sheet | FR-139, FR-178, SEC-10. Fewest permissions offered, tokens sealed, no writing code, and the one way out of ChurnGrid refuses any other call to those addresses before it is sent. The guard cannot see it, because it is encrypted | A stand-in server that records any call that would write | QuickBooks grants more than ChurnGrid uses, and Sage opens every company of the person who approves. Google's permission allows changes to the chosen sheets. Withdrawing it over there ends it at once |

---

## 15. Privacy, quality targets and running it

### 15.1 Privacy

The customer decides why and how data is used (the controller). ChurnGrid acts for them (the processor). Many records are companies, but sole traders, named contacts and free-text notes are personal data, so everything is treated as if it were. This section is a design, not legal advice. It needs checking by a data protection adviser before launch.

- **FR-150** **As little as possible.** Contact details are flagged and left out by default (FR-43). Names are shown to people and never used by a model.
- **FR-151** **Retention**, set for each workspace and applied every night:

| Data | Default | Range | Note |
|---|---|---|---|
| Single scores | 365 days | 30 to 1,095 days | |
| What another system sent about a record | As single scores | | Counted from the last time anything was sent about it. Sooner when a copy has the record (13.1), or when somebody discards it (FR-184) |
| Scoring runs | 24 months | 3 to 84 months | After 30 days only the last run of each day stays. The newest run always stays |
| Source copies | 24 months | 3 to 84 months | The newest copy always stays, and one behind a live version until that is replaced |
| Audit trail | 84 months | 12 to 120 months | |
| Uploaded files | 24 hours | Fixed | Only the resulting copy stays |
| Records scored together, or from a file | 7 days | Fixed | Sooner when somebody deletes them |
| Answers to HubSpot | 4 days | Fixed | For a repeat of the same request (FR-136) |
| Actions, and what monitoring found last | As long as the question is there | Fixed | Needed for "Did it work?". Erasure covers both (FR-153) |
| Monthly reports | As long as the question is there | Fixed | They are the record of what was said. Erasure takes a record out of them (FR-161) |
| Backups | 35 days | Set for each installation | Erased records leave backups when they expire |

- **FR-152** **Export.** Everything held about one record: rows and related rows of every copy, scores with their reasons, single scores, actions, what other systems sent, links by name, which monthly reports name it and which versions learned from it, as one JSON file. The page first says how much there is. The file goes when the page is closed, and otherwise in the coming night.
- **FR-153** **Erasure.** Only an Owner or Admin can ask, after proving again who they are (FR-18). ChurnGrid finds the record by its ID or its exact name, also when only another system has sent it, looks through everything and says what will be erased, what stays, and what is left for the person to do in other systems. Then someone types the ID to confirm, and ChurnGrid:
  1. removes the record and its related rows, including rows matched by tidied ID or approved name, from every copy, writing new files and new fingerprints, and marking those copies "1 record erased". Copies taken before the names were approved are included;
  2. removes it from every dataset and finished report (FR-161), and deletes its scores, single scores, actions with their notes, what monitoring found last, its links by name in every map version, kept Jev answers and lookups, the last comparison of two versions, kept answers to HubSpot, and what other systems sent about it. Files and batches of the last week that it was in go whole, and so do files that somebody is adding at that moment and connections that are not saved yet. Its name is taken out of merged spellings in every recipe version and out of notes that people wrote;
  3. adds a keyed hash of each of its IDs to a blocked list, so that neither the next sync nor another system brings it back, and does so before anything goes (FR-176);
  4. lists the versions that learned from it;
  5. records the request with a reference and counts, and no name.

  Rows count as the record's when a saved data map joins them to it, directly or by way of another table, and never by a value that another record has too. Each table counts as the newest data map says that joins it: one that was dropped since then still does, and a wrong join that somebody put right does not. Drafts do not count, nor does a data map that was saved after the confirmation. For a name, the last saved decision counts: a spelling that was later given to somebody else, or taken back, is not the record's. If a data map is saved between the search and the confirmation, the search has to be made again.

  Before anyone confirms, ChurnGrid lists rows under a similar name that nobody has approved, because those stay unless they are matched first.

  The order matters: the blocked list first, then what versions learned from, scores, runs and other files, then the copies, each table after those that were found by way of it, with its links by name. So a try that begins again still finds everything that is left. A copy that was half made begins again.

  When a name belongs to several records, the page lists their IDs, and somebody has to choose one.

  Afterwards, scoring the same ID, or one that is kept out because it is nearly the same, is refused with the words that it was erased here. That tells whoever may score here that there was an erasure, and is meant to: otherwise the record would come back by hand.

  It runs alone in its workspace, usually takes minutes and finishes within 24 hours, well inside the usual limit of one month. Nobody can stop it half way. If it does not finish, the page says why and it can be tried again, which carries on safely.

  Every table, column and kind of file has a written rule for what erasing does there. A test fails when a new one has none.

- **FR-175** **Which IDs mean the record.** An ID can be written in several ways, such as 00123 and 123, and a source can also tell two records apart by nothing else. ChurnGrid does not guess which it is. Before it says or copies anything (FR-152, FR-153), the search lists every ID that differs from the one asked for only in capitals, leading zeros, spaces and punctuation (FR-114), wherever it still is: in copies, scoring runs, what another system sent, single scores, files and batches, actions, answers to HubSpot, what versions learned from, and monthly reports. Each comes with its name, where it is, and from when to when. For each of them somebody has to say whether it is the same record or somebody else, and nothing is chosen for them.
  - What is exported, erased and blocked exactly as it is written is the ID that was asked for and those that were called the same, and no other.
  - Rows of other tables that write the ID in yet another way go with it as long as no ID was called somebody else. Otherwise nobody can say whose they are, so they stay, and the page says so.
  - An ID that was only used to score something by hand has no rows in other tables while another one like it is a record. They count as that one's.
  - When the ID that was asked for is nowhere, the search ends and names those that are.
  - Right before an erasure blocks anything, it looks again. If there is an ID that nobody has decided about, it stops, changes nothing, says so, and somebody has to search again. It never counts as done. When another one turns up while somebody is choosing, only that one is asked about, and what they said about the others stays.
  - A program that goes wrong, or means harm, can write one ID in thousands of ways. That must never make it impossible to erase somebody. So what another system sends to be scored is refused for an ID that single scores hold in 20 other ways already, unless a scoring run has it exactly as it is written, and so is any after the 20th in one file or batch. When a search still finds many, such as in the customer's own source, they are asked about 50 at a time, and somebody can give one answer for all that are not shown yet. One that comes after they were asked, and is only in a file, a batch or an answer to HubSpot, does not stop an erasure or ask them again. It goes as well.
- **FR-176** **What comes back.** The IDs that were erased never come back, from any copy or other system. An ID that is only written in another way is kept out too, because it is most likely the same record:
  - those that somebody called somebody else, and any other that was in the copies beside the erased one, are written down with the block, as keyed hashes, and are never kept out by it;
  - for any other, its rows are left out of each copy, another system is refused, and so is a score. Data health says how many rows of which table were left out (FR-148). ChurnGrid cannot say which IDs, because it only knows hashes, and it does not keep a list, which would hold the person's data again;
  - an Owner or Admin can let one in under Privacy, after proving again who they are (FR-18), by typing the ID exactly as the source writes it. It counts at once for other systems and scores, and for the source from its next copy, which then reads every row again. The IDs that were erased can never be let in. The audit trail says that one was let in and into which table, not which one.
- **FR-184** **Discarding what was only tried out.** The page of a source says how many records of a table another system has sent that its newest copy does not have. An Owner or Admin can discard all of them at once, after reading the first 20 IDs and what goes, because somebody real can be among them, and proving again who they are (FR-18):
  - what was sent about them, their scores, single scores, actions and answers to HubSpot, and their lines in monthly reports. Files and batches of the last week that one of them was in go whole;
  - never a record that any copy still kept has, also when the copy writes its ID in another way or belongs to a table that the question used before or uses now, and nothing that was sent after they were counted. No version learned from them, because only copies are learned from;
  - nothing is blocked. The same ID can be sent again, and counts as new.

  It runs alone in its workspace, as an erasure does. The audit trail says who asked and how many went. If it does not finish, the page says so and it can be done again.

- **FR-154** **What erasure means for a trained model.** A version holds patterns, not rows: split points, weights and totals over at least 12 rows, and category names only where 10 or more records share them. It is unlikely that anyone could be picked out. ChurnGrid still does not rely on that argument alone:
  - each affected version is marked, with a date 30 days ahead;
  - someone is told to train a replacement from the cleaned data, and ChurnGrid can prepare it;
  - after that date the version cannot be put live or rolled back to, and if it is still live its owners are reminded daily and the page says so;
  - its results and lineage stay, because they are counts.
- **FR-155** The audit trail keeps the record's ID, which no longer points to anyone. If a customer's IDs are names or email addresses, they stay readable there, and the page says so before anyone confirms. What somebody typed into the search is not written down, because it can be a name.
- **FR-156** **Decisions about people.** ChurnGrid suggests who to contact. It must not be used alone for decisions with a legal or similarly serious effect on a person. The terms say so, every score has its reasons, and a person always acts.
- **FR-157** **Leaving.** Deleting a workspace or organisation closes it at once, and removes its data once 30 days are over. An organisation's key is destroyed with it. Until then an Owner can cancel.
- **FR-158** A list of outside services, a processing agreement and a data protection impact assessment template come with the product. Jev, Companies House, the accounting systems and Google are listed as optional. The email service is listed as always used when the digest or notifications are on.

### 15.2 Quality targets

| # | Target | Measured by |
|---|---|---|
| **NFR-1** | One score by ID: 95 in 100 within 300 ms, 99 in 100 within 800 ms, at the API | Load test, and live |
| **NFR-2** | A scoring run of 100,000 records with reasons: under 5 minutes | Benchmark |
| **NFR-3** | Training on 10,000 records with 24 dates and three methods: under 10 minutes on 4 cores and 8 GB | Benchmark |
| **NFR-4** | A 1 GB CSV read, typed and stored: under 5 minutes, never over 2 GB of memory | Benchmark |
| **NFR-5** | Console pages usable within 1.5 seconds on an ordinary laptop, 3 seconds on a mid-range phone | Browser tests |
| **NFR-6** | Tables to 20 million rows, 200 columns. 250 sources and 50 questions in a workspace | Load test |
| **NFR-7** | Scoring API available 99.9% of each month. It keeps answering while a sync, a training or the queue is down | Uptime checks, failure tests |
| **NFR-8** | At most 5 minutes of data lost and 2 hours to recover | Restore drill each month |
| **NFR-9** | WCAG 2.2 AA in light and dark, 360 px to 1920 px | axe and hand checks |
| **NFR-10** | Same input, same version, same answer to 4 decimal places (what the API returns), on screen, by API, in a run and from HubSpot | Shared test set |
| **NFR-11** | From a Linux machine with Docker to a first sign-in: under 10 minutes, without reading code | The test of an installation, and somebody who has not seen it |

These are targets to be proved, not results.

### 15.3 Running it

- **Installing.** One compose file for a single machine, with the same images for larger installations. Every key and password is made for the installation and never replaced. The database roles are made when it starts, and it refuses to start with a default or easy secret.
- **FR-181** **One command installs it.** `./churngrid install`, on a Linux machine that has Docker and git:
  1. **Looks at the machine** and names everything that is missing at once, each with what to do: Docker, whether this person may use it, Compose, the engine beside the app, memory, disk, ports 80 and 443, and the clock, because a six-digit code depends on it. What is only short is a warning. What cannot work stops it before anything is made.
  2. **Asks two questions**: the address, and the folder for the backups. It asks again until an answer can be used, makes the folder, and tries whether the backups can write there. It says so when the folder is on the same disk as the data.
  3. **Makes every secret**, and waits until the person has said that a copy is in a safe place. It never makes new secrets beside a database that is already there, because they would open nothing.
  4. **Builds and starts** the programs, and says which one did not start and where to look. The front door stays shut.
  5. **Makes the first Owner** and prints the link where they choose a password, because email may not work yet. That works until the first person has come in.
  6. **Opens the front door and checks** each part, the front door and the pages too. Nobody can reach an installation that has no Owner yet, because whoever comes first runs it.

  Given again after any failure, it goes on where it stopped. A further command, `./churngrid email`, asks about the mail server, writes the settings and says whether the server takes the sign-in. It waits until the first Owner has come in, because with email anybody can sign up.
- **FR-182** **Moving to a new release.** A release is a tag. `./churngrid update` goes to the next one, and says how many more there are, because going back is only promised over one release (Upgrades, below).
  1. It stops before it changes anything when a part does not work, the backups are not healthy, the disk is nearly full, or somebody has changed files of ChurnGrid.
  2. It builds the new release while the old one goes on working.
  3. It waits for a backup that was made after it began, and says which moment that is.
  4. It changes the database, all or nothing, then replaces the programs, and checks that every part works, and that the worker and the backups run the new release.
  5. **When any step fails it goes back by itself** to the programs from before, which are still on the machine, and says what failed, that nothing was lost, and what to do. Changes to the database stay, because the release before works with them. `./churngrid back` does the same by hand, once, for a fault that is found later. If that fails, it can be given again.
- **FR-177** **Installation** is a page for the Owners of the organisation that runs the installation, which is the one that was made first. Others that share the installation are its customers. They neither see the page nor get an answer. It says whether each part works, is starting or needs a look, and what to do about one that does not work, when the last backup was made, how far one can go back, how the last drill went, how much room is left, and which release runs since when. It changes nothing: ChurnGrid has no power over the machine it runs on, and it asks nobody outside whether there is a new release.
- **Behind a firm's own proxy.** A setting names the trusted proxies, and is off unless set. The visitor's address is believed only from those.
- **Backups.** Every two minutes ChurnGrid marks a moment and copies everything up to there to a folder on another disk: the database's log, encrypted with a key of its own, and each new file as it is. The whole database is copied once a day. A deleted file stays in the backups until they expire. The wrapping key is never among them. Going back leads to one of those moments, so the database and the files always fit together. Each round checks that the way there is complete, and if not a new full copy begins at once. A folder belongs to one installation, and what others write into it is not believed. A restore drill runs each month by itself, builds the database on the side, compares the audit trails with their fingerprints and writes down the result. **Going back does not bring back whoever was erased or shut out since.** Erasures, people and keys that were shut out, and deletions of workspaces and organisations are written down outside the database too, each encrypted with the key of its organisation. After a restore the worker compares them with the database before it does anything else, erases again, and keeps the others out until an Owner decides on the page Installation. If the list is not whole, nothing runs until whoever runs ChurnGrid says so.
- **Seeing what is happening.** OpenTelemetry for traces, measures and logs. Alerts on: failed logins rising, audit chain mismatch, bundle fingerprint mismatch, refused addresses, queue age, scoring speed, sync failures, backup age.
- **Runbooks.** Lost key, suspected break-in, restore, stuck queue, provider sign-on failure, a wrong version live, a request from a regulator.
- **Upgrades.** Database changes work with the old and new code at once, so that either can be rolled back. A new engine version must give the same answers for every live version on the shared test set, or those versions stay on the old engine until replaced.

---

## 16. Working method

### 16.1 One task, one branch, one pull request

1. Begin in the folder the task belongs to. Preparing, training, scoring, forecasting and explaining belong in `churngrid-engine`. Everything else belongs in `churngrid-app`. A task that touches both starts with the contract.
2. Follow the steps in 16.3.
3. Restate the acceptance list, write tests first for rules, build, and run every check.
4. A person reviews the change against the task card and the definition of done, tries the demo step, and merges.
5. The main branch is always releasable.

### 16.2 Definition of done

- [ ] Everything under **Accept** is met and shown.
- [ ] Tests exist at the levels the card lists, and all checks pass.
- [ ] New tenant tables have a forced policy and an isolation test.
- [ ] Every change of state writes an audit entry, and refusals do too.
- [ ] Permissions come from the matrix, on the server.
- [ ] No row contents, names or secrets in logs.
- [ ] Screens match the prototype in light and dark at 360 and 1440 px, work by keyboard, and pass axe.
- [ ] Words match section 3.
- [ ] Database changes were read by a person and can be undone.
- [ ] This plan is updated if a rule changed.

### 16.3 Steps for each task

```text
Task <number>: <title>
Read CLAUDE.md, then sections <list> and task <number> of BUILD_PLAN.md, then the matching prototype screen.
1. Restate the acceptance criteria as a checklist.
2. List the files you will create or change. Ask before going outside the task's list.
3. Write failing tests first for the rules. Then build.
4. Run every check and fix what fails.
5. Say what changed, how to try it, and anything you were unsure about.
Do not start another task.
```

### 16.4 Task cards

`ID · Title · Size`, then **Goal**, **Build**, **Accept**, **Tests**, **Deps**. Size is how much there is to review: **S** is one module, **M** is several files in one area, **L** crosses areas and is the largest allowed.

---

## 17. Reference implementations

Copy these shapes. They fix the parts where a small slip would matter most. The SQL was run on PostgreSQL 16, and the splitting, window, model-loading and reasons code on current Polars and XGBoost. The TypeScript was only checked for syntax. Where a part has since been built and tested in `churngrid-app`, the code there is the reference: that is now true of 17.1 and 17.2.

### 17.1 Tenant tables and access

```sql
create table model_versions (
  id           text primary key,
  org_id       text not null references organisations(id),
  workspace_id text not null references workspaces(id),
  goal_id      text not null references goals(id),
  number       int  not null,
  stage        text not null check (stage in ('candidate', 'waiting', 'live', 'retired')),
  bundle_key   text not null,
  bundle_hash  text not null check (bundle_hash ~ '^[0-9a-f]{64}$'),
  dataset_id   text not null references datasets(id),
  created_at   timestamptz not null default now(),
  created_by   text not null,
  unique (goal_id, number)
);

-- Never two live versions for one question
create unique index one_live_version on model_versions (goal_id) where stage = 'live';

alter table model_versions enable row level security;
alter table model_versions force  row level security;

create policy tenant on model_versions
  using (
    org_id = current_setting('app.org_id', true)
    and workspace_id = current_setting('app.workspace_id', true)
  )
  with check (
    org_id = current_setting('app.org_id', true)
    and workspace_id = current_setting('app.workspace_id', true)
  );
```

```ts
// packages/db/src/tenant.ts: the only way to reach tenant tables
export interface Tenant { orgId: string; workspaceId: string; actor: Actor }

export async function withTenant<T>(tenant: Tenant, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    // The third argument limits each setting to this transaction, so a pooled connection cannot leak it
    await tx.execute(sql`select
      set_config('app.org_id', ${tenant.orgId}, true),
      set_config('app.workspace_id', ${tenant.workspaceId}, true)`);
    return work(tx);
  });
}
```

### 17.2 The audit chain

```sql
create function ledger_append(
  p_type text, p_actor jsonb, p_goal text, p_text text, p_ref text, p_detail jsonb
) returns bigint
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_org   text := current_setting('app.org_id');
  v_chain text := coalesce(nullif(current_setting('app.workspace_id', true), ''), v_org);
  v_seq   bigint;
  v_prev  bytea;
  v_at    timestamptz := clock_timestamp();
  v_detail_hash bytea := sha256(convert_to(coalesce(p_detail, '{}'::jsonb)::text, 'UTF8'));
  v_hash  bytea;
begin
  -- One writer at a time for each chain
  perform pg_advisory_xact_lock(hashtextextended(v_chain, 0));
  select seq, hash into v_seq, v_prev from ledger_entries
   where chain = v_chain order by seq desc limit 1;
  v_seq  := coalesce(v_seq, 0) + 1;
  v_prev := coalesce(v_prev, decode(repeat('00', 32), 'hex'));

  -- A JSON array keeps the parts apart, so two different entries can never look the same
  v_hash := sha256(convert_to(jsonb_build_array(
    encode(v_prev, 'hex'), v_chain, v_seq, extract(epoch from v_at), p_type, p_actor,
    p_goal, p_text, p_ref, encode(v_detail_hash, 'hex'))::text, 'UTF8'));

  insert into ledger_entries
    (org_id, chain, seq, at, type, actor, goal, text, ref, detail, detail_hash, prev, hash)
  values
    (v_org, v_chain, v_seq, v_at, p_type, p_actor, p_goal, p_text, p_ref, p_detail, v_detail_hash, v_prev, v_hash);
  return v_seq;
end $$;

revoke insert, update, delete, truncate on ledger_entries from churngrid_app;
revoke execute on function ledger_append from public;
grant  execute on function ledger_append to churngrid_app;
```

The built version adds three things: it refuses a workspace that belongs to another organisation, it includes the organisation in each fingerprint, and it tells an entry with no detail from one with empty detail.

The function runs as a role that owns nothing else. Detail has its own hash, so it can be removed for a legal reason without breaking the chain.

### 17.3 Connecting out safely

```ts
// packages/egress/src/dial.ts: look up, check every answer, connect to the one that was checked
export async function dial(host: string, port: number): Promise<net.Socket> {
  const answers = await dns.lookup(host, { all: true, verbatim: true });
  if (answers.length === 0) throw new EgressError("name-not-found");
  for (const { address } of answers) {
    if (!isPublicAddress(address)) throw new EgressError("address-refused");
  }
  // Use the checked address, not the name, so a second lookup cannot change it.
  // TLS still checks the certificate against the original host name.
  const socket = net.connect({ host: answers[0].address, port, timeout: 10_000 });
  await once(socket, "connect");
  return socket;
}
```

`isPublicAddress` works from a list of what is allowed (global unicast), unpacks IPv4 inside IPv6 first, and refuses anything it cannot read.

### 17.4 One preparation function

```python
# churngrid_engine/facts.py
PREPARE_VERSION = 1  # part of every dataset and model. Raise it when any step changes its answer


# churngrid_engine/prepare/__init__.py
def prepare(ready: Ready, refs: pl.DataFrame) -> Facts:
    """Facts for each pair of record and reference date, from only what was known before that date.

    Training passes many dates for each record, a run passes today for everyone, and one score passes one
    pair. There is no other way to work out a fact. `ready` holds the tables, cleaned, matched and sorted.
    """
    at = At(ready, *known_pairs(ready, refs))
    made = {fact.key: STEPS[step.kind].work(step, at) for step, fact in ready.asked.works}
    return Facts(ready.facts, at.pairs.with_columns(**column_facts(at), **made))
```

A joined table is sorted once by record and day. Each window is then two lookups in it, and not a join of every row with every date. Averages are added up window by window, so that one record gives the same answer to the last digit alone as among thousands:

```python
# churngrid_engine/prepare/windows.py
def between(keys: np.ndarray, record: np.ndarray, first: Days, end: Days) -> Places:
    """Where the rows of each record are that are dated from `first` up to, and not on, `end`."""
    return np.searchsorted(keys, key(record, first)), np.searchsorted(keys, key(record, end))


# churngrid_engine/prepare/steps/count.py
class Count(StepKind):
    def work(self, step, at):
        # Unknown when the record is not matched, or when the table began less than that long ago (FR-118)
        return at.count(step.table, step.days)
```

The test that matters most:

```python
@given(companies(), dates())
def test_the_future_never_changes_the_past(company, as_of):
    refs = one_ref(company.record_id, as_of)
    before = prepare(company.tables, company.map, company.recipe, refs)
    later = company.with_rows_added_on_or_after(as_of)
    after = prepare(later.tables, company.map, company.recipe, refs)
    assert_frame_equal(before, after)
```

### 17.5 Splitting by time

```python
def split_by_time(rows: pl.DataFrame, horizon_days: int) -> Split:
    dates = rows["as_of"].unique().sort()
    n = max(3, round(len(dates) * 0.25))
    while n < len(dates) / 2 and rows.filter(pl.col("as_of") >= dates[-n])["y"].sum() < 25:
        n += 1
    test_from = dates[-n]
    # A training row's outcome must be settled before the test starts
    settled = pl.col("as_of").dt.offset_by(f"{horizon_days}d") <= test_from
    return Split(
        train=rows.filter(settled),
        test=rows.filter(pl.col("as_of") >= test_from),
        gap=rows.filter(~settled & (pl.col("as_of") < test_from)).height,
    )
```

### 17.6 Opening a model

```python
def open_bundle(files: dict[str, bytes], expected: str) -> Model:
    if set(files) != {"manifest.json", "model.json"}:
        raise BundleRefused("unexpected files")
    digest = hashlib.sha256()
    for name in sorted(files):
        digest.update(name.encode() + b"\0" + hashlib.sha256(files[name]).digest())
    if not hmac.compare_digest(digest.hexdigest(), expected):
        raise BundleRefused("fingerprint does not match")

    manifest = Manifest.model_validate_json(files["manifest.json"], strict=True)
    if manifest.method == "logistic_regression":
        return LogisticModel(manifest, Weights.model_validate_json(files["model.json"], strict=True))

    check_tree_limits(files["model.json"], trees=2_000, depth=12)
    booster = xgb.Booster()
    booster.load_model(bytearray(files["model.json"]))  # JSON only: data, never code
    return TreeModel(manifest, booster)
```

### 17.7 Reasons that add up

```python
def explain(model: TreeModel, row: xgb.DMatrix) -> Explanation:
    # Exact Shapley values on the model's own scale. The last column is the starting point
    parts = model.booster.predict(row, pred_contribs=True, strict_shape=True)[0, 0]
    raw = model.sum_by_fact(parts[:-1])
    start = model.calibrate(parts[-1])
    chance = model.calibrate(parts.sum())

    total = sum(raw.values())
    scale = (chance - start) / total if abs(total) > 1e-9 else 0.0
    points = {fact: value * scale for fact, value in raw.items()}
    assert abs(start + sum(points.values()) - chance) < 1e-6 or scale == 0.0
    return Explanation(chance=chance, start=start, points=points, raw=raw)
```

### 17.8 Checking a HubSpot request

```ts
const MAX_AGE_MS = 5 * 60_000;

export function isGenuine(req: SignedRequest, clientSecret: string, now = Date.now()): boolean {
  // The public address from the settings, never the Host header. The raw body, because parsing first would change it
  const { method, url, rawBody, headers } = req;
  const v3 = headers["x-hubspot-signature-v3"];
  if (v3 !== undefined) {
    const sent = Number(headers["x-hubspot-request-timestamp"]);
    if (!Number.isFinite(sent) || Math.abs(now - sent) > MAX_AGE_MS) return false;
    const text = method + decodeSignedUri(url) + rawBody + String(sent);
    return same(Buffer.from(v3, "base64"), createHmac("sha256", clientSecret).update(text, "utf8").digest());
  }
  // Version 2, which HubSpot documents for workflow actions. It holds no time: the callback ID stops a repeat
  const text = clientSecret + method + url + rawBody;
  const got = Buffer.from(headers["x-hubspot-signature"] ?? "", "hex");
  return same(got, createHash("sha256").update(text, "utf8").digest());
}

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
```

### 17.9 Going live

```ts
export async function goLive(tenant: Tenant, versionId: string, reason: string) {
  requirePermission(tenant.actor, "promote");
  return withTenant(tenant, async (tx) => {
    // Locking the question makes two people pressing at once take turns
    const version = await lockGoalAndVersion(tx, versionId);
    if (version.quality === "none") throw new Problem(409, "This version is no better than guessing");
    if (version.replaceBy && version.replaceBy < today()) throw new Problem(409, "It learned from an erased record");

    const workspace = await getWorkspace(tx);
    if (workspace.secondApproval && version.stage !== "waiting") {
      await setStage(tx, versionId, "waiting");
      await addPromotion(tx, { versionId, requestedBy: tenant.actor.id, reason });
      return ledger(tx, "model.requested", `Approval asked for version ${version.number}`);
    }
    if (version.stage === "waiting" && version.requestedBy === tenant.actor.id) {
      throw new Problem(403, "A different person has to approve it");
    }
    await retireLive(tx, version.goalId);
    await setStage(tx, versionId, "live");
    await enqueue(tx, "score-everyone", { goalId: version.goalId, versionId });
    return ledger(tx, "model.live", `Version ${version.number} is live`);
  });
}
```

---

## 18. Phases and tasks

Eleven phases. Each ends with something that can be opened and tried. The order puts tenancy and audit first, because they are hard to add later, then the shortest path to one honest score, then everything around it.

### Phase 0: Foundations

**T0.1 · Repository and checks · M**
Goal: `churngrid-app` and `churngrid-engine` as in 11.4, with every check running.
Build: pnpm and uv workspaces, TypeScript and Python settings, linting, boundary rules, secret and dependency scanning, CI.
Accept: one command runs every check. A deliberate boundary break, a planted secret and an `import pickle` each fail the build.
Tests: a sample in each package. Deps: none.

**T0.2 · Local set-up · S**
Goal: one command starts PostgreSQL, object storage, all services and a trace viewer.
Accept: works from a clean clone on Windows, macOS and Linux with made-up data and no real credentials.
Tests: smoke test in CI. Deps: T0.1.

**T0.3 · Shared contract · M**
Goal: `packages/contract` with words, permissions, errors and first messages, producing JSON Schema and Pydantic classes.
Accept: a changed schema without regenerated files fails CI. A round trip TypeScript → Python → TypeScript keeps every value, including dates and unknowns.
Tests: property tests on both sides. Deps: T0.1.

**T0.4 · Database and tenancy · M**
Goal: roles, migrations, `withTenant`, organisations and workspaces (17.1).
Accept: the application role sees nothing without a tenant and cannot switch off a policy. A tenant table without a forced policy fails the build.
Tests: isolation suite, first part. Deps: T0.2.

**T0.5 · Audit chain · M**
Goal: `packages/ledger` with both chains, checking and hourly anchoring (17.2).
Accept: a row changed by hand is named by the check. Two hundred writes at once give one unbroken chain.
Tests: tamper, concurrency, removed detail. Deps: T0.4.

**T0.6 · Sealed values and encrypted storage · M**
Goal: `packages/vault` and `packages/storage` with all five key providers behind one interface.
Accept: a value sealed for one organisation or purpose will not open for another. Changing the wrapping key needs no change to contents.
Tests: known vectors, wrong tenant, truncated and altered files. Deps: T0.4.

**T0.7 · Outbound guard and networks · L**
Goal: `packages/egress`, the guard service and separated networks (17.3).
Accept: from the engine, every direct connection out fails. Every unsafe address in the table is refused, including a name whose answer changes.
Tests: unsafe-address table, changing DNS server, redirects. Deps: T0.2.

**T0.8 · Queue and engine skeleton · M**
Goal: jobs with tenant, progress, cancel and retry. The reader and the engine as separate images, both with job tokens.
Accept: killing a worker mid-job loses nothing. An expired or altered token is refused. The engine has no route out.
Tests: failure injection. Deps: T0.3, T0.4.

**T0.9 · Design system and shell · M**
Goal: `packages/ui` from the prototype: colours, type, the look in 4.4, every control in 4.5, tables that become cards, dialogs, charts, navigation, light and dark, and the Components page.
Accept: the Components page matches the prototype at 360 and 1440 px in both themes, by keyboard, with no axe findings (FR-162 to FR-165). A lint rule refuses a browser dropdown or date picker anywhere else.
Tests: visual and accessibility. Deps: T0.1.

### Phase 1: People

**T1.1 · Accounts and passwords · M**
Goal: sign up, sign in, email check, forgotten password, locks (FR-13, FR-17).
Accept: answers never show whether an email exists. Five wrong tries lock for 15 minutes.
Tests: end to end, timing. Deps: T0.4, T0.9.

**T1.2 · Second step · M**
Goal: authenticator set-up with QR, codes, recovery codes, trusted devices (FR-14 to FR-16).
Accept: a code cannot be used twice. No page opens before the second step is set up.
Tests: RFC 6238 vectors, replay, drift. Deps: T1.1.

**T1.3 · Passkeys and asking again · M**
Goal: passkeys, and a fresh code before risky changes (FR-14, FR-18).
Accept: every action listed in FR-18 asks again after 10 minutes.
Tests: virtual authenticator. Deps: T1.2.

**T1.4 · Organisations, workspaces and team · M**
Goal: create, switch, invite, change roles, remove (FR-10 to FR-12, FR-28).
Accept: the last Owner is safe. Removing someone ends their sessions within a second.
Tests: every route as every role against the matrix. Deps: T1.1, T0.5.

**T1.5 · Audit trail and account pages · M**
Goal: both trails with filters, detail, checking and export. Your account.
Accept: every action so far appears in plain words. Refusals appear too.
Tests: end to end. Deps: T1.4.

### Phase 2: Data in

**T2.1 · Safe file reading · L**
Goal: the sandboxed reader and every limit in 6.2, for all five formats.
Accept: every hostile file is refused with the message in 6.2. A 1 GB file stays under 2 GB of memory.
Tests: hostile file set, fuzzing, broken encodings. Deps: T0.8.

**T2.2 · Types and profile · M**
Goal: FR-41 to FR-43.
Accept: the messy sample gives the same types as the prototype. Contact details are flagged.
Tests: property tests on dates, numbers and mixed columns. Deps: T2.1.

**T2.3 · Copies · M**
Goal: dated copies in parts, fingerprints, shared unchanged parts, reading one record quickly (FR-44, 11.2).
Accept: one record's related rows from a 20-million-row table in under 50 ms once warm.
Tests: benchmark, same rows give the same fingerprint. Deps: T0.6, T2.2.

**T2.4 · Upload and Sources pages · M**
Goal: resumable upload, preview, choose tables, source list and source page.
Accept: a lost connection picks up where it stopped. Matches the prototype.
Tests: end to end. Deps: T2.3, T0.9.

**T2.5 · PostgreSQL · L**
Goal: the first live source: test, list tables, copy, changed-since, write check (FR-32 to FR-36).
Accept: each failure names its stage without the driver's words. Unsafe addresses are refused.
Tests: real servers in containers, hostile server. Deps: T2.3, T0.7.

**T2.6 · Schedules and changed shapes · L**
Goal: FR-45 to FR-48.
Accept: a renamed column stops the sync, keeps scores running on the last good copy, and is settled in one step.
Tests: every kind of change. Deps: T2.5.

### Phase 3: Map and recipe

**T3.1 · Data map · L**
Goal: suggest, edit, save and compare (FR-49 to FR-53).
Accept: suggestions match the prototype on all four sample companies. A refused join leaves no draft.
Tests: golden suggestions, end to end. Deps: T2.4.

**T3.2 · Matching by ID · M**
Goal: second IDs, tidying and its safeguards, tables with no dates (FR-52, FR-113, FR-114).
Accept: the prototype's untidy company numbers all find their client. Two IDs that would collide are matched exactly.
Tests: property test that tidying never joins two records whose IDs differ in the main table, golden table of ID forms. Deps: T3.1.

**T3.3 · Matching by name · M**
Goal: suggestions, the review screen, saved decisions and unknown facts (FR-115 to FR-118).
Accept: nothing is used before it is approved. The prototype's 318 names fall into the same groups. Erasing a record removes its links.
Tests: golden name pairs, T-22, 100,000 names against 50,000 records in under a minute. Deps: T3.2.

**T3.4 · `prepare` · L**
Goal: the one function and every clean, join and work-out step (17.4, FR-60, FR-61).
Accept: adding rows dated on or after a reference date never changes its facts. One pair gives the same answer as the same pair among thousands.
Tests: the property test in 17.4 for every step, golden facts from the prototype. Deps: T2.3, T0.3, T3.3.

**T3.5 · Recipe page · M**
Goal: steps, switches, Show views, facts preview, versions (FR-54 to FR-56).
Accept: every Show view uses real rows. Drafts never touch scoring.
Tests: end to end. Deps: T3.1, T3.4.

**T3.6 · Datasets · M**
Goal: training rows, frozen datasets and rebuilding (FR-62, FR-63).
Accept: a rebuilt dataset has the same fingerprint.
Tests: rebuild in CI. Deps: T3.4.

### Phase 4: Train and judge

**T4.1 · Is the data good enough? · M**
Goal: FR-64 to FR-68.
Accept: a list that holds only current clients is caught. A planted cancellation reason stops training and "Leave it out" fixes it. The small sample company is refused with the right numbers.
Tests: planted leaks of both kinds, limits either side. Deps: T3.6.

**T4.2 · Training · L**
Goal: split, three methods, weights, calibration, refit (17.5, FR-69 to FR-73).
Accept: random outcomes give "No better than guessing". No record is on both sides of a calibration pass. Same seed, same fingerprint.
Tests: made-up data with a known answer, leakage tests. Deps: T4.1.

**T4.3 · Bundles · M**
Goal: write and open plain-data bundles (17.6, FR-78, FR-79).
Accept: a pickle, an altered byte and an oversized tree are each refused.
Tests: hostile bundles. Deps: T4.2.

**T4.4 · Reasons · M**
Goal: exact values for all methods, in points (17.7, FR-86, FR-87).
Accept: parts add up to the score within one millionth on 10,000 rows, and match the reference SHAP library on the model's own scale.
Tests: comparison and property tests. Deps: T4.3.

**T4.5 · Train, Versions and version pages · L**
Goal: progress, cancel, results in plain words, technical detail (8.3, FR-74 to FR-76).
Accept: matches the prototype. The simple-rule message appears when it should.
Tests: end to end. Deps: T4.4.

**T4.6 · When they may leave · M**
Goal: FR-141, FR-142.
Accept: windows with too few outcomes are left out. Chances never fall as the window grows. The main score does not change by a single digit when timing is on.
Tests: made-up leavers with a known pace, property tests. Deps: T4.5.

**T4.7 · Is it as good for everyone? · M**
Goal: FR-172 to FR-174.
Accept: a planted sector in which leaving changes, or cannot be foreseen, comes first. Among made-up companies in which no group differs, at most 1 in 20 has a finding.
Tests: repeated simulation of both kinds, counts by hand. Deps: T4.5.

### Phase 5: Live scores

**T5.1 · Going live and going back · M**
Goal: stages, reasons, second approval, rollback (17.9, FR-103 to FR-107), and a version that nobody could test (FR-183).
Accept: two people pressing at once leave one live version. Nobody approves their own request.
Tests: concurrency, every stage change. Deps: T4.5.

**T5.2 · One score · L**
Goal: the scoring service behind every route (FR-80 to FR-83, 11.2).
Accept: meets NFR-1. Every row of the table in 9.1 behaves as listed.
Tests: load, contract, wrong bundle. Deps: T5.1, T2.3.

**T5.3 · Score one page and what-if · M**
Goal: existing, new and what-if, with reasons (FR-84 to FR-88).
Accept: same answer as T5.2. What-if is never saved.
Tests: end to end. Deps: T5.2.

**T5.4 · Scoring runs, Overview and Clients · L**
Goal: FR-89, FR-90, FR-92 and the three pages.
Accept: meets NFR-2. A change of version never shows as a jump in risk.
Tests: benchmark, end to end. Deps: T5.2.

**T5.5 · Actions · S**
Goal: FR-93, FR-94.
Accept: an action keeps the score that prompted it.
Tests: end to end. Deps: T5.4.

**T5.6 · Client timeline · S**
Goal: FR-147.
Accept: every dated row and score of a sample client appears once, on the right day. Rows a role cannot read are not sent to the browser.
Tests: end to end. Deps: T5.4.

**T5.7 · Revenue forecast · M**
Goal: FR-143, FR-144.
Accept: on made-up history, the true figure falls inside the range about 8 times in 10. Every missing part gives its own message.
Tests: repeated simulation, end to end. Deps: T5.4, T4.6.

### Phase 6: The guided journey

**T6.1 · Setup guide · L**
Goal: seven steps using the finished components (FR-31).
Accept: a new organisation goes from sign-up to a live score with the sample workbook and no help. Closing the browser at any step loses nothing.
Tests: end to end at phone and desktop width. Deps: T5.4, T3.5.

**T6.2 · Questions and bands · M**
Goal: several questions, their words, switching, bands (FR-29, FR-30).
Accept: "Accounts that may pay late" works from end to end with its own words on every screen.
Tests: a search of every page for words that belong to another question. Deps: T6.1.

**T6.3 · History, comparing and restoring · M**
Goal: FR-100 to FR-102, and comparing versions (FR-99).
Accept: from any score, five steps back reach the exact copies.
Tests: lineage walk for every score in the sample. Deps: T6.2.

### Phase 7: Developers

**T7.1 · API keys · M**
Goal: FR-125 to FR-127.
Accept: only a hash is stored. Replacing overlaps for 24 hours. Revoking is immediate.
Tests: each permission, expiry, address list. Deps: T5.2.

**T7.2 · Public API and Guide · L**
Goal: every path in 13.1, errors, limits, idempotency, generated documentation, Try it.
Accept: the Guide's samples run unchanged in CI in all three languages.
Tests: contract, fuzzing, limits. Deps: T7.1.

**T7.3 · Batches and scoring a file · M**
Goal: 100,000 records in the background, and FR-91.
Accept: bad rows are listed and the rest are scored. Exports are safe to open in a spreadsheet.
Tests: formula round trip. Deps: T7.2.

**T7.4 · Webhooks · M**
Goal: 13.3.
Accept: samples check a real signature. An address that turns private after saving is refused.
Tests: retries, changing DNS. Deps: T7.2, T0.7.

### Phase 8: HubSpot, more sources and Jev

**T8.1 · HubSpot questions settled · S**
Goal: answer the HubSpot rows of 2.4, first from the documentation and then in a developer test account with made-up records.
Accept: a written note with evidence, and any change to 13.4.
Tests: none. Deps: none. A person has to create the test account.

**T8.2 · HubSpot app and connection · M**
Goal: OAuth, sealed tokens, renewal, mapping page, disconnecting (FR-130, FR-133, FR-138).
Accept: tokens never appear in logs. Removing the app in HubSpot is noticed.
Tests: a stand-in HubSpot server. Deps: T8.1, T0.7.

**T8.3 · Send record for evaluation · L**
Goal: the workflow action from request to answer (17.8, FR-131 to FR-137).
Accept: a real workflow in the test account branches on the answer. Forged and repeated requests behave as in the prototype, and an old one with version 3 is refused.
Tests: signature vectors, slow answers, callback repeats. Deps: T8.2, T5.2.

**T8.4 · HubSpot as a source · M**
Goal: companies, deals, contacts and tickets with their links, first copy then changes.
Accept: keeps within HubSpot's limits with other apps running. Removed records are noticed.
Tests: stand-in server with limits and paging. Deps: T8.2, T2.6.

**T8.5 · S3, MySQL and SQL Server · L**
Goal: the remaining sources. Split into three pull requests.
Accept: each passes the same shared connector tests as PostgreSQL. S3 uses short-lived role access with an external ID.
Tests: containers, MinIO. Deps: T2.6.

**T8.6 · Jev · M**
Goal: 7.4, after settling the last two rows of 2.4.
Accept: switched off, no request can leave. The same note is never sent twice. At the limit, scoring carries on with the fact unknown.
Tests: masking set, planted instructions, stand-in service. Deps: T3.5, T0.7.

**T8.7 · Companies House · S**
Goal: FR-57.
Accept: facts are right for a past date, not only today.
Tests: stand-in service. Deps: T3.5, T0.7.

**T8.8 · Xero, QuickBooks and Sage · L**
Goal: settle the accounting rows of 2.4 in test companies, then FR-139 and FR-140. Split into three pull requests.
Accept: each passes the shared connector tests. A call that would write is refused before it leaves. Withdrawing approval in the accounting system is noticed within a day. A first copy keeps within each system's limits.
Tests: stand-in servers with limits, paging and expiring tokens. Deps: T2.6, T0.7. A person has to create the test companies.

**T8.9 · Google Sheets and links · M**
Goal: FR-178 to FR-180, with the approvals of T8.8 and the schedules, copies and shapes of T2.6.
Accept: each is copied on a schedule, typed, dated and checked for a changed shape. A call that would write is refused before it leaves. A link that leads on to a private address is refused. Withdrawing approval at Google is noticed within a day.
Tests: stand-in servers for Google and for a link. Deps: T8.8. A person has to try it with a real Google account.

### Phase 9: Company sign-on, watching and privacy

**T9.1 · Domains and SSO · L**
Goal: FR-21 to FR-24 for SAML and OpenID Connect.
Accept: works with two real identity providers in test accounts. Every known attack document is refused. The named Owner can still get in when the provider is down.
Tests: attack set, end to end. Deps: T1.3.

**T9.2 · SCIM · M**
Goal: FR-25 to FR-27.
Accept: passes a public SCIM conformance suite. Owners cannot be touched. Suspending ends sessions.
Tests: conformance, attacker set. Deps: T9.1.

**T9.3 · Monitoring · M**
Goal: FR-96 to FR-98.
Accept: a planted change is noticed, an ordinary month is not. Suggestions are never put live by ChurnGrid.
Tests: made-up drift. Deps: T5.4.

**T9.4 · Retention, export and erasure · L**
Goal: 15.1, with FR-175, FR-176 and FR-184.
Accept: after erasure, a search of the database, storage and caches finds the ID only in the audit trail. The next sync does not bring it back. An affected version is refused after 30 days.
Tests: search of everything, time travel. Deps: T6.3.

**T9.5 · Notifications and email · S**
Goal: FR-171.
Accept: notification emails hold no client details, only a link. The digest (T9.8) is the one exception.
Tests: end to end. Deps: T9.3.

**T9.6 · Data health · M**
Goal: FR-148.
Accept: planted problems of every kind are found, and the one that matters most to the version comes first.
Tests: one sample for each kind. Deps: T9.3.

**T9.7 · Did it work? · M**
Goal: FR-145, FR-146.
Accept: with no real effect, "linked to more staying" appears in at most 1 of 20 simulated companies. With a strong one it is found in most. Clients contacted later stay in the comparison.
Tests: repeated simulation, including people choosing the riskiest first. Deps: T5.5, T9.3.

**T9.8 · Weekly digest · M**
Goal: FR-149, FR-159, SEC-26.
Accept: nobody gets a client who is not on their list. Someone suspended a minute earlier gets nothing. A client name containing HTML arrives as plain text.
Tests: clock changes, hostile names, opting out. Deps: T9.5.

**T9.9 · Monthly report · M**
Goal: FR-160, FR-161.
Accept: every figure matches the screens it came from. The PDF opens in three common readers and can be read by a screen reader. Erasing a client removes it and marks the report.
Tests: comparison with the screens, erasure. Deps: T9.7, T9.4, T5.7.

### Phase 10: Ready for customers

**T10.1 · Threat model tests · L**
Goal: one automated test for each row of 14.2.
Accept: all 24 pass and are listed with their evidence in `docs/THREAT_MODEL.md`.
Deps: all earlier phases.

**T10.2 · Speed and failure · M**
Goal: prove NFR-1 to NFR-8.
Accept: a published table of results, including any target missed.
Deps: T9.4.

**T10.3 · Installing, backup and recovery · M**
Goal: 15.3.
Accept: someone who has not seen it installs from the guide. A restore drill meets NFR-8.
Deps: T10.2.

**T10.4 · Accessibility and words · S**
Goal: every screen checked by hand with a keyboard and a screen reader, and every word against section 3.
Deps: T9.5.

**T10.5 · Outside review · M**
Goal: an independent security test and a data protection review, with findings fixed.
Accept: nothing high or critical left open.
Deps: T10.1.

**T10.6 · Easier to run yourself · L**
Goal: FR-177, FR-181 and FR-182.
Accept: the test of an installation goes from an empty Linux machine to a first sign-in within NFR-11, moves to a new release, and goes back by itself from one with a broken migration and from one that does not start.
Tests: each step and each failure with a stand-in for Docker, and the whole of it in a throwaway machine.
Deps: T10.3.

---

## 19. Milestones, risks and release gate

### 19.1 Milestones

| # | After | What can be shown | What it proves |
|---|---|---|---|
| **M1** | Phase 2 | Sign in with a second step, drop in a spreadsheet, connect PostgreSQL, see it in the audit trail | Data arrives safely and tenants are apart |
| **M2** | Phase 4 | An honest result on real history, beside chance and a simple rule | The idea works. **Decide here whether to go on** |
| **M3** | Phase 6 | The whole journey from sign-up to a call list | A customer could use it alone |
| **M4** | Phase 8 | Scores inside HubSpot workflows and other systems | It fits where people already work |
| **M5** | Phase 10 | The release gate below | It is safe to sell |

M2 matters most. If a real company's history gives a result no better than sorting by renewal date, the product should offer that simple list and say so, and later phases should wait.

### 19.2 Risks

| # | Risk | Sign | Answer |
|---|---|---|---|
| R1 | Smaller companies have too few leavers to learn from | Training is often refused | The plain list by renewal date is useful on its own. Say how much more history is needed. Never combine customers' data |
| R2 | Results are good in testing and poor in use | "Did past scores come true?" falls short | Point-in-time facts, gap, leak checks, monitoring from the first run |
| R3 | Columns with no known past values flatter the result | Many facts marked "past values not known" | FR-61 marks them. The version page tests with and without them |
| R4 | Two languages drift apart | Contract tests fail | Generated types, one shared test set |
| R5 | Building company sign-on and SCIM takes longer than hoped | T9.1 grows | Placed late, uses tested libraries for the protocols, nothing else waits for it |
| R6 | HubSpot changes its rules or refuses the app | T8.1 finds a surprise | Settle it early. The API and webhooks do the same job without the app |
| R7 | Jev changes its price, answers or terms | Pinned version withdrawn | Optional, behind one interface, answers kept |
| R8 | People treat a score as a fact about a client | Actions with no thought | Reasons beside every score, wording about the model and not cause |
| R9 | Contacting clients changes the outcome being learned | Scores fall for clients who were contacted | Record actions against dates, note it on the version page, and compare with clients nobody contacted |
| R10 | One person holds all the knowledge | – | This plan, small tasks, runbooks, monthly restore drill |
| R11 | People approve name matches without looking | Hundreds approved within a minute | Only identical names can be approved together, and only after a warning. The rest are one by one |
| R12 | "Did it work?" is read as proof | Bonuses or budgets based on it | "Linked to", a likely range, and one sentence on why. Planned hold-back groups would be the next step |
| R13 | An accounting system changes its prices, limits or approval rules | A connection is refused, or costs more | One shared table and three small connectors. A spreadsheet export does the same job |
| R14 | A secret or personal detail reaches the public repository | It cannot be taken back | A check on every change, a scan of the full history before publishing, and no protection that depends on hidden code (D22) |

### 19.3 Release gate

Version 1 is ready when all of these are true:

- [ ] Every task is done to 16.2, and every rule here has a test that names it.
- [ ] The isolation suite, the permission matrix and all 24 threat tests pass.
- [ ] No fact can see its own future, shown by the property tests for every kind of step.
- [ ] NFR-1 to NFR-11 are measured, and any miss is written down and accepted.
- [ ] The outside security and data protection reviews have nothing serious open.
- [ ] A restore from backup has been done by someone following the runbook.
- [ ] A new person has gone from sign-up to a live score without help.
- [ ] Every open decision in 2.3 is closed.
- [ ] The prototype and this plan still agree, or the difference is listed in 4.3.
