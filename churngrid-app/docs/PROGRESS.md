# Progress

Task numbers are from the build plan. A task is done when its acceptance list is met and every check passes.

| Task                                     | State        | Notes                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0.1 Repositories and checks             | Done locally | The CI file is written but has never run, because there is no hosted repository yet                                                                                                                                                                                        |
| T0.2 Local set-up                        | Part done    | Database, storage and traces start with one command on Windows. The app's own services join as they are built. Not tried on macOS or Linux                                                                                                                                 |
| T0.3 Shared contract                     | Done         | First messages only. More arrive with the tasks that need them                                                                                                                                                                                                             |
| T0.4 Database and tenancy                | Done         | Organisations and workspaces. The isolation suite grows with every table                                                                                                                                                                                                   |
| T0.5 Audit chain                         | Done         | Anchors go to locked object storage. The hourly run is a schedule in the queue                                                                                                                                                                                             |
| T0.6 Sealed values and encrypted storage | Done         | Tested against a real Vault server. AWS signing matches AWS's published example, but AWS, Google and Azure themselves have not been tried                                                                                                                                  |
| T0.7 Outbound guard and networks         | Done         | `pnpm check:network` starts a whole installation and tries to break out of it. It is not in CI, because it needs the engine repository beside this one                                                                                                                     |
| T0.8 Queue, reader and engine skeleton   | Done         | A killed worker's job carries on elsewhere. Memory limits do not apply on Windows, only on Linux                                                                                                                                                                           |
| T0.9 Design system and shell             | Done         | Measured against the prototype at 360 and 1440 px in both themes. Tried in Chromium only                                                                                                                                                                                   |
| T1.1 Accounts and passwords              | Done         | Sign up, confirm, sign in, forgotten password and locks. No real mail service has been tried, only a stand-in server over TLS                                                                                                                                              |
| T1.2 Second step                         | Done         | QR code, six-digit codes, recovery codes and trusted devices. Tested against the RFC's own examples. No real phone has been tried yet                                                                                                                                      |
| T1.3 Passkeys and asking again           | Done         | Passkeys, the ten-minute rule, moving to a new phone, and the security half of Your account. Asked again today: a new phone, new recovery codes and a new passkey. The other changes in FR-18 join as they are built. Tried with Chromium's virtual device, not a real one |
| T1.4 Organisations, workspaces and team  | Done         | Make and switch workspaces, invite, change roles, remove and leave. Every route is called as every role and compared with the matrix. Suspending comes with SCIM (Phase 10). Workspace settings and deletion are not built                                                 |
| T1.5 Audit trail and account pages       | Done         | Both trails with filters, one entry in full, checking and download. Choosing colours. The switch for the weekly digest comes with the digest                                                                                                                               |
| T2.1 Safe file reading                   | Done         | Five kinds of file, 37 hostile files and 2,000 damaged ones. 1 GB of CSV takes 37 seconds and 126 MB of memory. The sandbox itself needs Linux, so its tests run in a container. On Windows and macOS files are read without it, for development only                      |

## Differences from the plan

- **SeaweedFS instead of MinIO** for local storage. It speaks the same S3 language.
- **Migrations are plain SQL files** with a small runner, not Drizzle's generator. Forced policies, roles and functions have to be written by hand anyway, and a test compares the result with the code.
- The audit writer also refuses a workspace that belongs to another organisation, and includes the organisation in each fingerprint. The plan's sample in 17.2 did not.
- An entry with no detail and an entry with empty detail now have different fingerprints. In the plan's sample they matched.
- **Our own job queue** on one PostgreSQL table, not pg-boss. Each organisation gets a fair share, a job keeps the stages it has finished, and there is no second system with its own permissions.
- **The prototype's style sheet, not Tailwind.** The product and the prototype then share one set of rules, and the content policy can stay strict.
- **There is no basic engine** in this repository. Everything is written to be public, so there is nothing to hide behind one.
- **"Type or pick" chooses nothing until the down arrow is pressed.** Otherwise Enter would replace a new value with the first suggestion.
- **Azure RSA keys** can wrap a value for anyone who has the public half. Database permissions, and not the wrapping, are what stop a planted key.
- **Vault Transit** only over https.
- **Our own sign-in code on Node's cryptography, not Better Auth.** Better Auth 1.7 saves session tokens as they are, with no setting to save only their fingerprint (SEC-11), and does not remember that a six-digit code was used (FR-14). Both would have meant replacing its core. Passkeys and company sign-on will still use known libraries.
- **An organisation is made when the email is confirmed,** not when the form is sent, so nobody can claim an address that is not theirs. Two organisations may have the same name.
- **Tries are counted by email, whether or not anybody has it.** An unknown address therefore locks in the same way, and the answer gives nothing away.
- **An authenticator key is shown again only to the sign-in that asked for it,** so a page can be reloaded, but nobody else who knows the password can see it.
- **An organisation cannot be deleted while it holds the key of somebody's second step.** Leaving (FR-157) has to move those keys first. Otherwise a password alone would be enough to set up a new app.
- **A passkey still signs in while the password is locked.** Someone guessing passwords can then not keep the owner out.
- **Moving to a new phone also ends every other session and trusted device,** and makes new recovery codes, because the old phone may be lost.
- **Five wrong codes send a different email from five wrong passwords,** because by then the password is known to somebody.
- **A front door (Caddy) stands before the console and the API.** It writes down who is asking. The console's own way to the API is for development and tests only.
- **Invitations are counted in the audit trail**, at most 100 a day for each organisation. Counting the invitations themselves would let somebody withdraw each one and send another.
- **Removing somebody or changing their role signs them out of every organisation**, not only that one. A session belongs to a person. It is the simpler and safer of the two.
- **The email of an invitation names nobody**, neither the organisation nor who sent it. Otherwise anybody could have ChurnGrid send words of their own to a stranger. The page behind the link shows both the organisation and the role.
- **Team is a page of its own for now.** It moves into Settings when the other settings are built.
- **The worker compares each hourly copy of the audit chains with the one before,** and logs `audit-chain-changed` or `audit-chain-gone`. Until now the copies were made but nothing looked at them. "Check the chain" compares with the last two days of copies as well.
- **The trail is downloaded as a file, not copied to the clipboard** as in the prototype, because a real trail can be too long for that.
- **XLSX is read with Python's own zip and XML parsers, not `python-calamine`.** Calamine holds a whole sheet in memory, including the empty space around a stray cell far away. Reading it as a stream keeps memory low, stops at the first `DOCTYPE`, and adds no library that touches hostile files.
- **The reader keeps files encrypted on its disk** and opens them a piece at a time in memory. The plan's scratch space was in memory, where a 5 GB upload did not fit.
- **Hidden sheets are left out,** and the preview says so, because whoever sends a workbook often does not know they are there.
- **What somebody searched for in the trail is not written down when they download it,** only that they searched, because it may be a name (FR-112).
