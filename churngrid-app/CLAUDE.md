# churngrid-app

The app half of ChurnGrid: console, API, worker, reader, outbound guard, reader and connectors. The engine is a separate repository, `../churngrid-engine`.

## Before starting a task

Read the task and its sections in `../churngrid/BUILD_PLAN.md`, then the matching screen in `../churngrid/prototype`. One task at a time. `docs/PROGRESS.md` says what is done.

## Rules that are easy to break

- **Written to be public.** No secret, personal detail or private address, not even in history. No protection may depend on this code being hidden. `node scripts/check-public.mjs` looks for them, and runs with every check. Nothing is pushed or published without being asked.
- Tenant tables are only reached through `withTenant`. A new table needs a forced policy, or the migration fails.
- A migration that has run is never edited. Add another.
- Every change of state writes an audit entry with `append`, in the same transaction.
- Permissions come from `packages/contract/src/permissions.ts`, checked on the server.
- Screens are built from `packages/ui`. A browser's own `select`, `input`, `dialog` or `button` anywhere else fails the lint. A new control goes on the Components page.
- Only `packages/egress` connects to the outside. Only `packages/db` opens a database connection.
- Models are plain JSON. No pickle, joblib, dill or cloudpickle.
- Made-up companies and people only. No real credentials anywhere, including tests.
- After changing `packages/contract/src/engine.ts` or `problems.ts`, run `pnpm contract:generate`.
- Words on screens follow section 3 of the plan. Plain British English.

## Commands

|                                      |                                              |
| ------------------------------------ | -------------------------------------------- |
| `pnpm check`                         | Every check. Needs Docker. About 40 seconds  |
| `pnpm check:fast`                    | The same without Docker or the network       |
| `node scripts/check-the-checks.mjs`  | Plants faults and makes sure they are caught |
| `pnpm dev:up` then `pnpm db:migrate` | Local database, storage and traces           |
| `pnpm format`                        | Tidies everything                            |
