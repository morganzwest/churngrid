# ChurnGrid engine

ChurnGrid tells a business with recurring revenue which clients are likely to leave, and what points that way. This is the part that learns and scores. It is a Python program that gets a file and a question, and gives back an answer.

It is an early preview, tried on made-up companies only.

## What it does

| Folder                      | Does                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `churngrid_engine/prepare`  | Turns tables into facts as they stood on a day, and looks for columns that give the answer away       |
| `churngrid_engine/models`   | Trains three methods, tests them on later months, scores, and says what moved each score              |
| `churngrid_engine/watching` | Forecasts the revenue, compares the data with what a version learned from, and says if contact helped |
| `tests`                     | Tests on made-up companies, some of them with faults planted in them                                  |

It never connects to anything outside, and has no accounts and no lasting secrets. A trained model is saved as plain JSON, so opening one cannot run code.

## Where it belongs

[The front page](../README.md) says what ChurnGrid is for. [`churngrid-app`](../churngrid-app) has the website, the API and everything that reads customers' data. It starts this engine and sends it work. [How it works](../churngrid-app/docs/HOW-IT-WORKS.md) explains in plain words what the engine does. Numbers such as FR-60 and SEC-30 in the code are from [the build plan](../churngrid-plan/BUILD_PLAN.md).

The messages between the app and the engine are described once, in `churngrid-app`, and the Python classes for them are made from that. So this folder needs `churngrid-app`, even for its tests.

## Check it

You need Node 24 and Python 3.13. Node only starts the checks. It installs what it needs inside this folder.

```bash
node scripts/check.mjs
```

It checks the formatting, the rules (no pickle, no way out), the boundaries between the parts and the tests. It needs no Docker.

[CLAUDE.md](CLAUDE.md) has the rules for changing it, for people and coding agents alike.
