# churngrid-engine

The private half of ChurnGrid: preparation, training, timing, forecast, reasons and drift. **Never publish this repository, and never describe its methods in `churngrid-app`.**

Read the task and its sections in `../churngrid/BUILD_PLAN.md` first (sections 7, 8, 9 and 17). One task at a time.

- One function prepares data, for training, for everyone and for one record (FR-60). Nothing dated on or after the reference date is ever used.
- Models are plain JSON. No pickle in any form (SEC-30).
- The engine never connects to anything. It is given files and answers.
- It holds no accounts, no sessions and no lasting secrets.
- Messages come from `churngrid-contract`, generated in `churngrid-app`. Do not redefine them here.
- `about()` lists an ability only once its task is finished.

`node scripts/check.mjs` runs every check, including one that looks for private details in `churngrid-app`. It expects both folders side by side.
