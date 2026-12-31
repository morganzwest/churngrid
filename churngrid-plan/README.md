# ChurnGrid: the plan and the prototype

ChurnGrid tells a business with recurring revenue which clients are likely to leave, what points that way, and what those clients are worth. This repository says what it should be. The product itself is in two others.

There is no licence yet, so all rights are reserved.

## What is here

|                                  | What it is                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`prototype/`](prototype)        | Every screen, to click through. Download the folder and open `prototype/index.html` in a browser. Nothing to install                                                   |
| [`BUILD_PLAN.md`](BUILD_PLAN.md) | What to build and why: the words, screens, rules, data, API, security and tasks. The code refers to its numbers, such as FR-60 (what it must do) and SEC-20 (security) |
| [`style/`](style)                | How pages and controls should look. `node style/build.mjs <folder>` writes it as one page that opens in a browser                                                      |

**The companies, people and connections in the prototype are made up.** Its models are real but simpler than those of the product, and train in your browser. What you do stays in that browser.

The plan is long. To learn what ChurnGrid does, read sections 1 to 4. What is built so far is not here but in `docs/PROGRESS.md` of `churngrid-app`.

## Where it belongs

Three repositories, in folders beside each other:

- `churngrid` is this one.
- `churngrid-app` has the website, the API and everything that touches customers' data. Its README says how to try and run the product.
- `churngrid-engine` learns and scores.

## Check it

You need Node 24.

```bash
node scripts/check-public.mjs
```

It looks for secrets, personal details and private addresses, in the files and in the history. There are no tests here: the prototype is something to look at. `scripts/icons.mjs` copies the prototype's icons out of IBM's Carbon set, and its first line says how.
