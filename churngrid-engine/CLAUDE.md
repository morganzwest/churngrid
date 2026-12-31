# churngrid-engine

The Python half of ChurnGrid: preparation, training, timing, forecast, reasons and drift.

Read the task and its sections in `../churngrid-plan/BUILD_PLAN.md` first (sections 7, 8, 9 and 17). One task at a time.

- **Written to be public.** No secret, personal detail or private address, not even in history. No protection may depend on this code being hidden. `node ../scripts/check-public.mjs` looks for them.
- One function prepares data, for training, for everyone and for one record (FR-60). Nothing dated on or after the reference date is ever used.
- Models are plain JSON. No pickle in any form (SEC-30).
- The engine never connects to anything outside. It is given files and answers.
- It holds no accounts, no sessions and no lasting secrets.
- Messages come from `churngrid-contract`, generated in `churngrid-app`. Do not redefine them here.
- `about()` lists an ability only once its task is finished.
- Made-up companies and people only.

`node scripts/check.mjs` runs every check. It expects `churngrid-app` beside this folder.
