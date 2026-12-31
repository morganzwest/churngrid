# Security

ChurnGrid holds the records of a firm's clients, and the passwords or keys to the systems they come from. This page says what protects them, what nobody has checked yet, and how to report a problem.

## Report a problem

> **TO FILL IN BEFORE THIS IS PUBLISHED:** an email address for security reports, and who reads it.
>
> Address: `____________________`

Until then, tell whoever gave you ChurnGrid, in private. Please do not write it where others can read it before it is fixed.

Say what you did, what happened, what you expected, and which commit you have (`git rev-parse HEAD`). Use made-up data, on an installation of your own. Do not send the records of real people, nor real passwords or keys.

If you run ChurnGrid and think that somebody has broken in, begin with [A suspected break-in](docs/RUNNING.md#a-suspected-break-in).

## Which version is looked after

Only the newest state of the branch `main`. There are no numbered releases yet.

## What nobody has checked yet

- **No outside security test.** The tests were written by those who built ChurnGrid. [What a tester needs](docs/REVIEW.md) is ready.
- **No outside review of data protection.** The same page has what an adviser needs.
- **Real providers.** Company sign-on, the staff directory, HubSpot, the accounting systems and the key services of Amazon, Google and Microsoft were tried with stand-ins, not with the real ones.
- **Signed images and a list of what is in them.** Nothing is published yet, so each machine builds its own.

[The threat model](docs/THREAT_MODEL.md#not-proved-here) ends with the controls that no test shows.

## What protects the data

Each of these has tests. [The threat model](docs/THREAT_MODEL.md) lists 24 threats and leads from each to its tests.

**Between organisations**

- The database itself keeps organisations and workspaces apart. Each table with their data has a rule that the programs cannot switch off, so a mistake in the code shows nothing instead of somebody else's rows.
- Each organisation has its own key. Stored files, and the passwords and keys of your sources, are encrypted with it. That key is itself encrypted with one that you hold.
- **The rest of the database is not encrypted by ChurnGrid.** Whoever gets hold of its disk can read the names of clients, what they pay, scores, reasons and the audit trail. Use a machine whose disk is encrypted. The backups of the database are encrypted.

**People**

- Whoever signs in with a password needs a second step: an app on their phone or a passkey. In a browser that they chose to trust it is left out for a while, normally 30 days. Risky changes ask for it again.
- Five roles say who may do what. The server checks at every request, whatever the screen shows.
- Whatever changes something is written in an audit trail, in the same step as the change itself. Each entry is chained to the one before, so a changed or missing entry shows. A copy of the newest fingerprints is kept outside the database, where it is locked.

**Files and other systems**

- A separate program opens files. It can reach the internet only through the guard, and on Linux the system restricts it further. It never sees a model or somebody else's data.
- One program, the guard, is the only way out for the programs that hold your data. It refuses private and internal addresses, unless whoever runs ChurnGrid has allowed one.
- Passwords and keys for your sources are sealed. No page and no API shows them again.

**Models**

- The program that learns has no way out at all, and keeps no secrets.
- A saved model is plain data, never code, so opening one cannot run anything.

**The code**

- The checks look for secrets, personal details and known faults in the packages that ChurnGrid uses, for JavaScript and for Python. No protection depends on the code being hidden.

## What goes out

The first line happens in every installation, and the second in each that gets its own certificate. Nothing else is sent until somebody sets it up.

| Where to                                      | What                                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Have I Been Pwned                             | The first five characters of the fingerprint of a new password, to see whether it was stolen. Never the password         |
| A certificate authority                       | The name of your installation, to get the certificate for `https://`                                                     |
| Where you got the two repositories from       | Whether there is a new release. Only when you give `./churngrid update`                                                  |
| Your mail server                              | Emails to people in your team. The weekly digest names clients                                                           |
| Your databases, buckets and accounting system | Questions for the data. Nothing about your clients is written there                                                      |
| Google, and the servers of the links you add  | Which sheet or file to fetch, with the approval or the link that opens it                                                |
| Your webhooks and HubSpot                     | IDs, chances, the main reason, and names of questions and sources                                                        |
| Companies House                               | Company numbers                                                                                                          |
| Jev, by TypeSafe                              | The text of the notes that you choose, with names, email addresses and telephone numbers masked as far as they are found |
| Your sign-on provider                         | That somebody wants to sign in                                                                                           |

## What you have to do yourself

- Keep the key of the installation and the backups away from the machine. [Running ChurnGrid](docs/RUNNING.md#2-make-the-secrets) says how.
- Whoever runs an installation holds its database and its keys, and could read everything in it. Choose them with that in mind.
- Move to new releases. [How](docs/RUNNING.md#a-new-release).
- Answer people who ask what you hold about them, or want it erased. ChurnGrid helps with [its own part](docs/GUIDE.md#erase-somebody), not with your other systems.
