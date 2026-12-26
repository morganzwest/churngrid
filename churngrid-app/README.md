# ChurnGrid app

ChurnGrid tells a business with recurring revenue which clients are likely to leave, why, and what they are worth.

This is the app half. It has no licence yet, so all rights are reserved, and it is not finished: see [docs/PROGRESS.md](docs/PROGRESS.md).

## Starting

You need Node 24, pnpm 12, Python 3.13 and Docker. Everything else installs inside this folder.

```bash
pnpm install
pnpm check          # every check
pnpm dev:up         # local database, storage and traces, with made-up data only
pnpm db:migrate     # makes the roles and tables
```

| Local service       | Address                                 |
| ------------------- | --------------------------------------- |
| PostgreSQL          | `127.0.0.1:55432`, database `churngrid` |
| Object storage (S3) | `http://127.0.0.1:58333`                |
| Traces              | `http://127.0.0.1:56686`                |

## What is here

| Package             | Does                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `packages/contract` | Words, permissions, errors, audit types and the messages an engine must speak. Python classes are generated from it |
| `packages/db`       | Migrations, roles and `withTenant`, the only way to reach tenant data                                               |
| `packages/ledger`   | The audit chain: add, check, and anchor outside the database                                                        |
| `packages/testing`  | A real throwaway database and made-up tenants for tests                                                             |
| `python/contract`   | The generated Python classes                                                                                        |
