# churngrid-app

The app half of ChurnGrid: console, API, worker, reader, outbound guard, reader and connectors. The engine is in `../churngrid-engine`, and the plan in `../churngrid-plan`.

## Before starting a task

Read the task and its sections in `../churngrid-plan/BUILD_PLAN.md`, then the matching screen in `../churngrid-plan/prototype`. One task at a time. `docs/PROGRESS.md` says what is done.

## Rules that are easy to break

- **Written to be public.** No secret, personal detail or private address, not even in history. No protection may depend on this code being hidden. `node ../scripts/check-public.mjs` looks for them, and runs with every check. Nothing is pushed or published without being asked.
- Tenant tables are only reached through `withTenant`. A new table needs a forced policy, or the migration fails.
- A migration that has run is never edited. Add another.
- Every change of state writes an audit entry with `append`, in the same transaction.
- Permissions come from `packages/contract/src/permissions.ts`, checked on the server.
- Screens are built from `packages/ui`. A browser's own `select`, `input`, `dialog` or `button` anywhere else fails the lint. A new control goes on the Components page.
- A risky change (FR-18) starts with `auth.recentlyProved(session)`. In the console it runs inside `guard` from `lib/again.tsx`.
- A route inside an organisation goes in `ROUTES` in `apps/api/src/organisations.ts` with the permission it needs, and in the list in its test. Never check a role by hand.
- Who people are is read only by `packages/auth`, through its own database role. An answer never shows whether an email has an account.
- Only `packages/egress` connects to the outside. Only `packages/db` opens a database connection.
- Models are plain JSON. No pickle, joblib, dill or cloudpickle.
- Made-up companies and people only. No real credentials anywhere, including tests.
- After changing `packages/contract/src/engine.ts` or `problems.ts`, run `pnpm contract:generate`.
- Words on screens follow section 3 of the plan. Plain British English.

## Commands

|                                      |                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `pnpm check`                         | Every check. Needs Docker. About fifteen minutes                                      |
| `pnpm try`                           | The console and API to look at, on a throwaway database                               |
| `pnpm check:network`                 | Starts a whole installation and tries to break out of it. Needs `../churngrid-engine` |
| `pnpm check:install`                 | Installs and updates ChurnGrid with `./churngrid` on a throwaway Linux machine        |
| `pnpm check:browser <names>`         | The console's browser tests, some or all, one checkout at a time                      |
| `pnpm check:fast`                    | Only what needs no Docker or network, so no database or browser tests                 |
| `node scripts/check-the-checks.mjs`  | Plants faults and makes sure they are caught                                          |
| `pnpm dev:up` then `pnpm db:migrate` | Local database, storage and traces                                                    |
| `pnpm format`                        | Tidies everything                                                                     |
