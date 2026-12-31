# ChurnGrid: the plan and the prototype

ChurnGrid tells a business with recurring revenue which clients are likely to leave, what points that way, and what those clients are worth. This folder says what it should be. The product itself is in [`churngrid-app`](../churngrid-app) and [`churngrid-engine`](../churngrid-engine).

## What is here

|                                  | What it is                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`prototype/`](prototype)        | Every screen, to click through. Download the folder and open `prototype/index.html` in a browser. Nothing to install                                                   |
| [`BUILD_PLAN.md`](BUILD_PLAN.md) | What to build and why: the words, screens, rules, data, API, security and tasks. The code refers to its numbers, such as FR-60 (what it must do) and SEC-20 (security) |
| [`style/`](style)                | How pages and controls should look. `node style/build.mjs <folder>` writes it as one page that opens in a browser                                                      |

**The companies, people and connections in the prototype are made up.** Its models are real but simpler than those of the product, and train in your browser. What you do stays in that browser.

The plan is long. To learn what ChurnGrid does, read sections 1 to 4. What is built so far is in [Progress](../churngrid-app/docs/PROGRESS.md).

There are no tests here: the prototype is something to look at. `node scripts/icons.mjs` copies its icons out of IBM's Carbon set, and its first line says how.
