# Speed and failure

What the plan asks for (BUILD_PLAN.md, 15.2), and what was measured. Everything was measured on one desktop computer with nothing heavy running beside it that we know of, and with made-up data. A miss is written down here, not left out.

| Target                                                                                                     | Measured                                | Result |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------ |
| **NFR-1** One score by ID over the API: 95 in 100 within 300 ms, 99 in 100 within 800 ms                   | 193 ms and 207 ms                       | Met    |
| **NFR-2** Everyone scored with reasons, 100,000 clients: under 5 minutes                                   | 105,402 clients in 24 seconds           | Met    |
| **NFR-3** Training on 10,000 clients with 24 dates and three methods: under 10 minutes on 4 cores and 8 GB | Not measured yet                        |        |
| **NFR-4** A CSV file of 1 GB read, typed and stored: under 5 minutes, never over 2 GB of memory            | Not measured yet                        |        |
| **NFR-5** Pages usable within 1.5 seconds on an ordinary laptop, 3 seconds on a mid-range phone            | Not measured yet                        |        |
| **NFR-6** Tables to 20 million rows and 200 columns, 250 sources and 50 questions in a workspace           | Not measured yet                        |        |
| **NFR-7** Scoring goes on while a sync, a training or the queue is down                                    | It answered each time                   | Met    |
| **NFR-8** At most 5 minutes of data lost and 2 hours to recover                                            | 114 seconds lost, 60 seconds to recover | Met    |

NFR-7 also asks for 99.9% of each month. Only an installation that has run for months can say that.

NFR-8 was measured with a small installation: a database of 12 MB. Recovering takes longer with many files or a large database. The clock ran from the loss until somebody had signed in again, and the folder of the backups and `infra/.env` were at hand.

## How each was measured

Run these one at a time, on a computer that has nothing else to do, in a terminal of Linux, a Mac or Git Bash.

| Target                           | Command, in `churngrid-app` unless it says otherwise                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| NFR-1, NFR-2, sources of NFR-6   | `SPEED=on pnpm exec vitest run apps/api`                                                                                       |
| NFR-3                            | In `churngrid-engine`: `node scripts/uv.mjs run pytest -s tests/speed.py`                                                      |
| NFR-4, rows and columns of NFR-6 | `node scripts/turn.mjs node scripts/reader-test.mjs -s tests/speed.py`                                                         |
| NFR-5                            | `SPEED=on pnpm check:browser --project "desktop light" --project "phone light" --workers 1`                                    |
| NFR-7                            | `pnpm exec vitest run packages/scores/test/single.test.ts`, which stops the worker, the reader and the way out, and asks again |
| NFR-8                            | `pnpm check:restore`, which loses an installation at the worst moment and gets it back                                         |

## Scores and pages in more detail

| What                                                | Limit     | Measured |
| --------------------------------------------------- | --------- | -------- |
| One score by ID over the API, 95 in 100 (NFR-1)     | 300 ms    | 193 ms   |
| One score by ID over the API, 99 in 100 (NFR-1)     | 800 ms    | 207 ms   |
| One score by ID over the API, half of them          | None      | 141 ms   |
| The very first of them                              | None      | 167 ms   |
| A run of 105,402 clients with their reasons (NFR-2) | 5 minutes | 24 s     |
| Overview, asked once                                | None      | 158 ms   |
| A page of clients, searched and sorted, asked once  | None      | 352 ms   |
| One client, asked once                              | None      | 60 ms    |
| The rows of one client, asked once                  | None      | 67 ms    |

- **What was asked:** 500 made-up clients, none of them twice, four at a time, from the same computer over plain HTTP with an API key. The pages were asked of the service itself, without HTTP.
- **What else ran:** nothing heavy that we know of, only the usual desktop programs. The whole computer was never more than 28% busy, this test included. The database of another test was still there when it began and gone when it ended.

## The computer

Intel Core i7-13700K, 128 GB, Windows 11. PostgreSQL, the storage and whatever needs Linux ran in Docker Desktop, everything else directly on Windows, at a lower priority and on the eight fast cores only.

**Not measured:** a server with Linux, the way through the proxy with TLS, more than four requests at a time, and a long time in use.
