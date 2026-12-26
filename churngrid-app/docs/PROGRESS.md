# Progress

Task numbers are from the build plan. A task is done when its acceptance list is met and every check passes.

| Task                                     | State        | Notes                                                                                                                                      |
| ---------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| T0.1 Repositories and checks             | Done locally | The CI file is written but has never run, because there is no hosted repository yet                                                        |
| T0.2 Local set-up                        | Part done    | Database, storage and traces start with one command on Windows. The app's own services join as they are built. Not tried on macOS or Linux |
| T0.3 Shared contract                     | Done         | First messages only. More arrive with the tasks that need them                                                                             |
| T0.4 Database and tenancy                | Done         | Organisations and workspaces. The isolation suite grows with every table                                                                   |
| T0.5 Audit chain                         | Done         | Anchors go to a folder for now. Locked object storage comes with T0.6, and the hourly run with T0.8                                        |
| T0.6 Sealed values and encrypted storage | Next         |                                                                                                                                            |
| T0.7 Outbound guard and networks         | Not started  |                                                                                                                                            |
| T0.8 Queue, reader and engine skeleton   | Not started  |                                                                                                                                            |
| T0.9 Design system and shell             | Not started  |                                                                                                                                            |

## Differences from the plan

- **SeaweedFS instead of MinIO** for local storage. It speaks the same S3 language.
- **Migrations are plain SQL files** with a small runner, not Drizzle's generator. Forced policies, roles and functions have to be written by hand anyway, and a test compares the result with the code.
- The audit writer also refuses a workspace that belongs to another organisation, and includes the organisation in each fingerprint. The plan's sample in 17.2 did not.
- An entry with no detail and an entry with empty detail now have different fingerprints. In the plan's sample they matched.
