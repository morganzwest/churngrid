# Running ChurnGrid

How to install ChurnGrid on a machine of your own, look after it, and put it right when something goes wrong.

- [Install it](#install-it)
- [Settings](#settings)
- [Behind your own proxy](#behind-your-own-proxy)
- [Backups](#backups)
- [What to watch](#what-to-watch)
- [A new release](#a-new-release)
- [When something goes wrong](#when-something-goes-wrong)
- [Not there yet](#not-there-yet)

Every command is given in the folder `churngrid-app`. On Linux, `./churngrid` does most of what is needed, and says what it can do when you give it alone. The other commands begin with the same words, so this page calls them `cg`. For those, set this once in each terminal, on Linux or a Mac:

```bash
alias cg='docker compose -f infra/compose.yml'
```

On Windows use PowerShell, not Git Bash, which changes the paths in some of these commands:

```powershell
function cg { docker compose -f infra/compose.yml @args }
```

## Install it

### What you need

- **A machine with Docker** and Docker Compose 2.24 or later. Linux is best for a real installation. Docker Desktop on Windows or a Mac is fine for trying it. On Linux, your user has to be in the group `docker`: `sudo usermod -aG docker $USER`, then sign in again. That gives it full power over the machine.
- **About 16 GB of memory** for a few thousand clients. That is an estimate: nobody has measured it yet. `infra/compose.yml` gives each program a limit, and those add up to about 24 GB. A limit is not what a program uses. It is where it is stopped: training at 10 GB, and reading a file at 6 GB. With 24 GB they can all reach theirs at once. Docker Desktop on Windows takes only half of the computer's memory unless you give it more, so look at what it has: `docker info`.
- **50 GB of free disk**, and more if you copy large tables. ChurnGrid keeps each copy of your data for 24 months, or as long as the page Privacy says. The monthly restore drill also needs room for the whole database once more.
- **A name**, such as `churngrid.example`, that leads to the machine. Ports 80 and 443 have to be reachable from the internet, because that is how ChurnGrid gets and renews its certificate. If yours may not be, put it [behind your own proxy](#behind-your-own-proxy) with a certificate of your own. To try it on your own computer, use `https://localhost`. The browser then warns about the certificate, which is expected.
- **A folder for backups on another disk or another computer**, such as a network share that this machine has connected.
- **A password manager**, or another safe place away from the machine.
- **ChurnGrid itself:** `git clone https://github.com/morganzwest/churngrid.git`. Then give `git checkout` with the name of [the newest release](https://github.com/morganzwest/churngrid/releases), such as `v1.4.0`.

### With one command

On a Linux machine:

```bash
./churngrid install
```

1. It looks at the machine, and names everything that is missing at once. `./churngrid check` does only that.
2. It asks where people will open ChurnGrid and which folder the backups go to, and makes that folder.
3. It makes every key and password, writes them to `infra/.env` and waits. **Copy that file into your password manager now, with the name of the release beside it.** Without it nobody can open the data or the backups, and nobody can make it again. Never keep a copy with the backups: whoever has both can read everything.
4. It builds and starts ChurnGrid. The first time this takes several minutes.
5. It asks for the name of your organisation, your name and your email, and prints a link.
6. It lets people in, and checks each part. Now open the link: choose a password, sign in, and set up the second step with an authenticator app. The page speaks of a new password, and that is right for the first one too.

If something fails, it says what to do. Then give the same command again: it goes on where it stopped, and never replaces a key. `infra/churngrid.log` has what the last command wrote.

Then [let it send email](#let-it-send-email) and [check that a backup can be used](#check-that-a-backup-can-be-used). Everybody else is invited in ChurnGrid, under Team.

**Owners see how the installation is doing** on the page Installation: whether each part works, when the last backup was made, how much room is left, and which release runs. Only the organisation that was made first has that page. Others that you let use the same installation do not, and do not get it if that one is ever deleted.

### If it does not work

`./churngrid check` names the part that does not work, and `./churngrid logs` with its name shows what it wrote.

| What you see                                         | What to do                                                                                                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| "required variable … is missing a value"             | `infra/.env` is not there, or that line is missing. See [the secrets](#2-make-the-secrets), or [a lost key](#a-lost-key) if it was there before |
| "prepare didn't complete successfully"               | `cg logs prepare` says why, or `infra/churngrid.log` after `./churngrid`. Most often a setting is missing                                       |
| "bind source path does not exist"                    | The folder for the backups is not there, or its disk is not connected                                                                           |
| `backup` writes `EACCES`                             | It may not write to that folder. See [the folder](#1-make-the-folder-for-the-backups)                                                           |
| The page does not open, or warns about a certificate | `cg logs front` says whether the certificate came. The name has to lead to this machine, and port 80 has to be reachable                        |

### Let it send email

Without a mail server ChurnGrid works, but it cannot send invitations, new passwords, notifications or the weekly digest. On Linux:

```bash
./churngrid email
```

This works once the first Owner has chosen a password, because with email anybody can sign up. It asks about your mail server, writes the settings and says whether the server takes the sign-in. Afterwards put the new `infra/.env` in place of the copy in your password manager. By hand, add these lines to `infra/.env`, then give `cg up -d` again:

```bash
CHURNGRID_MAIL='smtps://name:password@mail.example:465'
CHURNGRID_MAIL_FROM='ChurnGrid <churngrid@example.com>'
```

- For port 587 write `smtp://` in place of `smtps://`. The connection is always encrypted, so port 25 does not work.
- In the name and password, write `%25` for `%`, `%40` for `@`, `%3A` for `:`, `%2F` for `/` and `%23` for `#`.
- If the mail server is on your own network, name its address in `CHURNGRID_ALLOW_PRIVATE` as well.
- Choose a sender whose mailbox somebody reads.

To check it, choose "Forgotten password" with your own address. If no email comes, give `cg logs worker guard`. `email-refused` means that the mail server was reached and did not take that one email: check the sender, and whether this sign-in may send to that address. `email-not-sent` means that the connection was not made, or ended half way, and `schedule-failed` with `send-mail` that the next email did no better, so the server could not be used. The line of `guard` for your mail server says whether it was reached. `connected` means yes, so check the name, password and sender. `address-refused` means that it is on your own network: name it in `CHURNGRID_ALLOW_PRIVATE`.

When a mail server refuses the address of somebody who has joined, ChurnGrid shows it beside their name on the page Team. It does not show it for an invitation. Some servers take an email and send it back later. That answer goes to the sender's mailbox, and ChurnGrid does not see it.

An address with a sign that nobody sees, such as a space without width, is not taken. Whoever has an account with one from before still signs in, by typing or pasting it as it was, or with a passkey. They cannot ask for a new password or come in through the company's provider with it. An Owner invites them at the same address without that sign, and removes the old account from the team once they have joined. If a directory looks after them, correct the address there instead.

### Check that a backup can be used

Wait until `cg ps` shows `backup` as healthy. Then:

```bash
cg exec backup node main.mjs drill
```

It builds the whole database from the backups on the side, looks at it and removes it. `"ok": true` is what you want. ChurnGrid does the same by itself once a month, the first time right after the first backup. If it says that a drill is running already, that is the one: try again in a few minutes.

### By hand, on Windows or a Mac

`./churngrid` works on Linux only. These steps do the same, also there.

#### 1. Make the folder for the backups

Check first that the disk or share is connected, and make the folder inside it: `/mnt/backups/churngrid` and not `/mnt/backups` itself. Then ChurnGrid stops with an error when the share is missing, and does not write to this machine by mistake.

On Linux, the program that writes the backups is user number 70, and only it needs to get in:

```bash
sudo install -d -m 700 -o 70 -g 70 /mnt/backups/churngrid
```

A share from a Windows server takes its owner from how it is connected, so give it the mount options `uid=70,gid=70,dir_mode=0700,file_mode=0600`.

On Windows or a Mac, use a folder on a disk of this computer, such as a second or external one. Write it with forward slashes, such as `D:/backups/churngrid`. Docker Desktop does not reach a network drive with a letter such as `Z:`.

#### 2. Make the secrets

```bash
docker run --rm -it -v "$PWD/infra:/infra" node:24-alpine node /infra/first-run.mjs
```

It asks where people will open ChurnGrid and where the backups go. Then it makes every key and password and writes them to `infra/.env`. It never replaces a file that is there.

**Copy that file into your password manager now.** Without it nobody can open the data or the backups, and nobody can make it again. Write down with it which release you installed, because a restore needs the same: `git describe --tags`, or `git rev-parse HEAD` if you are between two. Never keep a copy with the backups: whoever has both can read everything.

ChurnGrid refuses to start with a password or key that is missing, short or a known default.

#### 3. Start it

```bash
cg up -d --build
```

The first time takes ten minutes or so. After that `cg ps` should show every program as running, and `api`, `postgres`, `storage` and `backup` as healthy. The backups count as healthy after the first full one, which takes a few minutes. `prepare` runs once and stops, so only `cg ps -a` shows it.

#### 4. Make the first Owner

```bash
cg run --rm first-owner
```

It builds a small program first. Then it asks for the name of your organisation, your name and your email, and prints a link, which works once and for 24 hours. Open it, choose a password, sign in, and set up the second step with an authenticator app. The page speaks of a new password, and that is right for the first one too. No email is needed for any of this.

The command works until the first person has come in. Everybody else is invited in ChurnGrid, under Team.

## Settings

They are lines in `infra/.env`. After each change, give `cg up -d` **and replace the copy in your password manager**. All but the first two are optional.

**Never set one of them in the terminal**, with `export` for example. Docker Compose takes that value before the one in the file. `./churngrid` stops then and names it. `cg` does not.

| Setting                                            | What it is                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHURNGRID_ADDRESS`                                | Where people open ChurnGrid, such as `https://churngrid.example`                                                                            |
| `CHURNGRID_BACKUP_FOLDER`                          | Where the backups go. The folder has to be there, or `cg up` stops with an error                                                            |
| `CHURNGRID_BACKUP_DAYS`                            | How long backups are kept. 35 unless you say otherwise. Somebody who was erased leaves the backups after as long                            |
| `CHURNGRID_MAIL`, `CHURNGRID_MAIL_FROM`            | Your mail server, and the sender                                                                                                            |
| `CHURNGRID_TRUSTED_PROXIES`, `CHURNGRID_FRONT`     | Only [behind your own proxy](#behind-your-own-proxy)                                                                                        |
| `CHURNGRID_ALLOW_PRIVATE`                          | Addresses on your own network that ChurnGrid may connect to, such as `10.1.2.0/24`, separated by commas. Without it, it refuses all of them |
| `CHURNGRID_OUTGOING`                               | The addresses that ChurnGrid connects from. It shows them to whoever has to let it through a firewall                                       |
| `CHURNGRID_READS_AT_ONCE`                          | How many files or databases are read at the same time. Two, and each may need 4 GB                                                          |
| `CHURNGRID_HUBSPOT_ID`, `CHURNGRID_HUBSPOT_SECRET` | Your app at HubSpot: [how to make it](../hubspot-app/README.md)                                                                             |
| `CHURNGRID_BOOKS_APPS`                             | Your apps at [accounting systems](ACCOUNTING.md) and [Google](GOOGLE-SHEETS.md), on one line: `'{"xero":{"id":"…","secret":"…"}}'`          |
| `CHURNGRID_AWS_ACCESS`                             | Who you are at Amazon, to read files with a role: `'{"arn":"…","accessKeyId":"…","secretAccessKey":"…"}'`                                   |
| `CHURNGRID_EARLIER_KEY`                            | The key from before, while it is [being replaced](#a-suspected-break-in)                                                                    |
| `CHURNGRID_HTTP_PORT`, `CHURNGRID_HTTPS_PORT`      | Other ports than 80 and 443. For HTTPS, put the port into `CHURNGRID_ADDRESS` too, and set `CHURNGRID_FRONT` to the same address without it |

## Behind your own proxy

ChurnGrid writes down the address of each visitor, slows down one that guesses passwords, and can tie an API key to certain addresses. If a load balancer or proxy of yours stands in front, every visitor seems to come from that. Name it, and ChurnGrid believes what it says about the visitor:

```bash
CHURNGRID_TRUSTED_PROXIES='10.0.0.5 10.0.1.0/24'
CHURNGRID_FRONT=http://churngrid.example
```

- The first is each address or range that your proxy connects from, with a space between two. The proxy has to send `X-Forwarded-For`, as almost all do, and pass on the name that was asked for. nginx does that only with `proxy_set_header Host $host;`, and visitors get an empty page without it.
- The second is for a proxy that holds the certificate and passes visitors on over plain HTTP to port 80. Leave it out if your proxy connects over HTTPS. `CHURNGRID_ADDRESS` stays the one that people open.
- **Name nothing else.** Whoever connects from one of these addresses can claim to be anybody. Name your proxy and not the whole network, and let only the proxy reach ports 80 and 443.

Without this setting ChurnGrid believes nobody, and anything a visitor says about their own address is thrown away.

To check it, sign in and look at the audit trail: the entry shows your own address. If it shows the proxy's, that is the address to name.

With Docker Desktop, every visitor seems to come from Docker itself. Never name that address as a proxy: anybody could then claim to be anybody. On Linux, the same happens to visitors over IPv6 unless Docker's own network has IPv6.

### On the same machine as your proxy

If a web server on this machine has ports 80 and 443 already, let ChurnGrid listen elsewhere, where only this machine can reach it. Give `./churngrid install`, which stops because the ports are taken. Then [make the folder for the backups](#1-make-the-folder-for-the-backups) and [the secrets](#2-make-the-secrets) by hand, add these to `infra/.env`, and give `./churngrid install` again:

```bash
CHURNGRID_HTTP_PORT=127.0.0.1:8080
CHURNGRID_HTTPS_PORT=127.0.0.1:8443
CHURNGRID_FRONT=http://churngrid.example
```

Let your web server pass visitors on to `http://127.0.0.1:8080`. Then sign in, and look at the audit trail for the address that your entry shows. That is the one your web server seems to come from: name it in `CHURNGRID_TRUSTED_PROXIES`, and give `cg up -d`. On Linux nobody else can come from it, as long as both ports begin with `127.0.0.1:`.

## Backups

The program `backup` runs all the time. Every two minutes it marks a moment and backs up everything up to there: the database, and each file that is new. Once a day it makes a full backup of the database, so that going back never takes long.

- **What is in the folder.** The database is encrypted with `CHURNGRID_BACKUP_KEY`. Files are encrypted with the keys of their organisations, which only `CHURNGRID_KEY` opens. Both keys are in `infra/.env` and nowhere in the folder.
- **What is lost** if the machine burns down: what happened since the last marked moment, two minutes or a little more.
- **Something that was deleted** stays in the backups until they expire, after 35 days. Then nothing of it is left. That is so for a whole workspace or organisation too. An organisation's keys are destroyed with it, but the backups of the database have them, so its files in the backups can be read until those have expired as well.
- **What a restore must not undo** is in `notes/` in the folder as well: who was erased, removed or suspended, which keys and directory tokens were closed, and which deletions were asked for, cancelled or begun. ChurnGrid writes each of these down outside the database within seconds, and the backups copy it with the next round. Each is encrypted with the key of its organisation. Its name can be read: a number, a time, what kind it is, and the IDs of the organisation and of the request. They expire with the backups, a day later.
- **If the folder cannot be reached or is full**, the database keeps its log until it can go on, up to 10 GB. After that ChurnGrid makes a new full backup.
- **After a long break, or with a wrong clock**, nothing from before expires until there are two new full backups, a day apart.
- **One folder belongs to one installation.** ChurnGrid writes nothing into the folder of another.
- **Keep a second copy of the folder** where this machine cannot write. Whoever takes over the machine could otherwise delete the backups too, or change the fingerprints of the audit trails in them.

| To                                    | Command                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| See from when to when you can go back | `cg exec backup node main.mjs points`                                                                 |
| Try the backups now                   | `cg exec backup node main.mjs drill`                                                                  |
| Read what each drill showed           | the files in `drills/` in the folder of the backups. On Linux, everything in that folder needs `sudo` |

A drill proves the database. Twice a year, prove the rest too, on another machine:

1. **Give it a copy of the folder of the backups, never the folder itself.**
2. Put your copy of `.env` into `infra/` there. Set `CHURNGRID_BACKUP_FOLDER` to the copy of the folder and `CHURNGRID_ADDRESS=https://localhost`, and take out `CHURNGRID_FRONT` if it is there. On Linux the copy has to belong to user 70: `sudo chown -R 70:70` and the folder.
3. `cg run --build --rm restore`
4. `cg up -d --build front engine reader`. That leaves out the programs that write backups and that send emails and webhooks.
5. `cg run --rm --no-deps worker node main.mjs go-on`. Without the worker nothing compares the backup with what had happened since, and nobody gets in before that. This only compares, and sends nothing.
6. Sign in on that machine as an Owner, with a password and a code, and open a client. Write down how long it all took.
7. **Check with `hostname` that you are on the test machine.** On the real one the next command deletes the database and every file. Then give `cg down --volumes`, and delete the copy of the folder and of `.env`.

## What to watch

`./churngrid check` shows whether each part works, as the page Installation does, and ends with an error if one does not. `cg ps` shows it for each program. `cg logs --since 1h` shows what they wrote, a line of JSON for each event. No line holds a client's data. Have your monitoring look for these:

| Event                   | What it means                                                                                                        | What to do                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit-chain-changed`   | Somebody changed the audit trail in the database                                                                     | [A suspected break-in](#a-suspected-break-in), at once                                                                                                                                                        |
| `audit-chain-gone`      | A whole audit trail is gone. That is right only within an hour of `workspace-deleted` or `organisation-deleted`      | The same, if neither was                                                                                                                                                                                      |
| `backup-failed`         | One round of backups did not work. The next comes after two minutes                                                  | If it repeats, read `error`: most often the folder is full or not connected. **Once the share is back, give `cg restart backup`** and look at `cg ps` until it is healthy. Nothing that was backed up is lost |
| `backup-base-failed`    | The daily full backup did not work                                                                                   | The same                                                                                                                                                                                                      |
| `backup-drill-failed`   | The backups could not be used. `backup` is not healthy until a drill passes, and tries again after a day             | Read `faults`. [What each means](#a-drill-that-failed)                                                                                                                                                        |
| `backup-log-incomplete` | Nothing leads to the newest moment, and a new full backup was begun                                                  | You cannot go back to a moment between the two full backups. If it repeats, the folder is too slow or often away                                                                                              |
| `backup-names-refused`  | Storage holds files with names that ChurnGrid never gives                                                            | [A suspected break-in](#a-suspected-break-in): somebody else has written there                                                                                                                                |
| `backup-files-gone`     | More than half of the files are gone from storage since the last round                                               | Right only if a large workspace or an organisation has just been deleted. Otherwise [restore](#restore) before the backups of those files expire                                                              |
| `backup-folder-empty`   | The folder of the backups was empty, and new backups were begun there                                                | Right if you chose a new folder. Otherwise its disk or share is not connected, or somebody emptied it. Connect it, then `cg restart backup`                                                                   |
| `backup-not-told`       | The backups go on, but could not tell the database how they are doing. The page Installation then shows old news     | If it repeats, `cg logs postgres`                                                                                                                                                                             |
| `workspace-deleted`     | The 30 days after an Owner deleted a workspace were over, and everything of it is gone                               | Nothing                                                                                                                                                                                                       |
| `organisation-deleted`  | The same for a whole organisation, with its keys                                                                     | Nothing                                                                                                                                                                                                       |
| `deletion-failed`       | One of these stopped half way. It goes on after five minutes, from where it was                                      | If it repeats, `cg ps`: most often the database or the storage is away                                                                                                                                        |
| `went-back`             | The database is from an earlier backup. What had happened since was done again, as often as the numbers say          | [After a restore](#after-a-restore). If nobody restored anything, [a suspected break-in](#a-suspected-break-in)                                                                                               |
| `not-compared`          | The database is from an earlier backup, and nothing runs, because the worker cannot find out what happened since     | `why` is `missing` or `unreadable`: [after a restore](#after-a-restore). It is `away`: `cg ps`, and it tries again every half minute                                                                          |
| `notes-not-written`     | What a restore must not undo could not be written down outside the database. It tries again every minute             | If it repeats, `cg ps`: most often the storage is away. With `WentBack` the worker starts again and compares                                                                                                  |
| `notes-gone`            | The list of it in storage is shorter than it was. The database still has everything                                  | Somebody emptied that storage, or it is new. If nobody did, [a suspected break-in](#a-suspected-break-in)                                                                                                     |
| `schedule-failed`       | Something that runs by the clock failed. `kind` says what                                                            | If it repeats for the same one, [a stuck queue](#a-stuck-queue)                                                                                                                                               |
| `email-refused`         | The mail server did not take one email. `forGood` says that it is not tried again. `answer` is the server's code     | Nothing, if it is one now and then. If it is every email, check the sender, and whether the sign-in may send                                                                                                  |
| `email-not-sent`        | An email could not be handed over, and is tried again. `error` says why, and `answer` is the server's code           | Nothing, if it is one now and then. With `schedule-failed` for the same minutes, the mail server is away: [let it send email](#let-it-send-email)                                                             |
| `sign-ins-locked`       | Five or more people or addresses are locked out after wrong passwords or codes. Said every 15 minutes while it lasts | Somebody may be guessing. The audit trail of each organisation has the addresses. Block them in your firewall                                                                                                 |
| `jobs-late`             | Work of this `kind` has waited for more than 15 minutes. Said every 15 minutes while it lasts                        | [A stuck queue](#a-stuck-queue)                                                                                                                                                                               |
| `answer-slow`           | Another system waited more than 0.8 seconds for a score or for a change of a record                                  | Nothing, unless there are many. Then `docker stats`: the machine is too small or something else keeps it busy                                                                                                 |
| `failed`                | One job failed. Whoever started it was told                                                                          | Nothing, unless there are many                                                                                                                                                                                |
| `lost`                  | A worker stopped in the middle of a job, and another took it over                                                    | If it repeats, the machine has too little memory                                                                                                                                                              |
| `poll-failed`           | The worker cannot reach the database                                                                                 | `cg ps`, then `cg logs postgres`                                                                                                                                                                              |
| `request-failed`        | The API made a mistake                                                                                               | If there are many, `cg logs api`                                                                                                                                                                              |

The program `guard` writes a line for each connection to the outside. An `outcome` of `address-refused` means that somebody gave an internal address as a source or a webhook.

**A program that has stopped writes nothing.** So also check once an hour that `cg ps` shows `backup` as healthy, and once a month that `backup-drill-passed` was written.

Also watch from outside that `https://churngrid.example/api/health` answers, and that the disk is not filling up.

## A new release

A release has a name such as `v1.4.0`, which is a tag in the repository. On Linux:

```bash
./churngrid update
```

If your installation was made by hand, before there was a `./churngrid`, give `./churngrid install` once instead. It keeps the settings, the keys and all data, and builds the programs again.

1. It gets the names of the new releases, shows what is new in the next one and asks whether to go on. It goes one release at a time.
2. It stops before it changes anything if a part does not work, the backups are not healthy, the disk is nearly full or somebody has changed files of ChurnGrid.
3. It builds the new release while people go on working, and waits for a backup.
4. It changes the database, starts the new programs and checks each part. ChurnGrid is away for a minute or two. Work that was under way goes on by itself.

**If anything fails, it goes back by itself** to the programs from before and says what failed. Nothing is lost: changes to the database are made all or not at all, and those that were made stay, because each release works with the changes of the next one. `infra/churngrid.log` has what the new programs wrote.

If you find a fault later, `./churngrid back` goes back to the release before. That works once after each update, and not after a second one. If the machine was switched off during an update, give the same command.

If `./churngrid back` fails, give it again. If it says that `index.lock` exists, git was cut off: make sure that no other git runs there, and delete the file that it names. If it fails twice, do it by hand. `infra/.update` holds the commit from before: give `git checkout` with the one after `commit=`. Then give `cg up -d --build`, and delete `infra/.update` when everything works.

Write the name of the release beside the copy of `.env` in your password manager: a restore needs the same one.

### By hand

```bash
cg exec backup node main.mjs points
git rev-parse HEAD
git pull
cg up -d --build
```

The first line has to end with a time a few minutes ago, in UTC. Write down the commit from before, and put the new one beside `.env` in your password manager.

`prepare` changes the database first, then the programs start again. Work that was under way goes on by itself.

**To go back**, give `git checkout` with what you wrote down, and `cg up -d --build` again. The database does not have to go back: each release works with the changes of the next one. That holds for one release back, not for several. Before the next update, give `git checkout main`.

### Making a release

For whoever works on ChurnGrid:

- Give a commit a tag: `git tag -a v1.5.0`, with what is new in words for whoever looks after an installation. `./churngrid update` shows them.
- Database changes have to work with the programs of the release before, or going back breaks.
- A new setting needs a default. If there cannot be one, the update stops and names it, and the words of the tag have to say what to write.
- The `churngrid` of the release before does the update. What it needs from the new one has to stay as it is: the names of the programs, `main.mjs check`, `points` and `health`, and `infra/.env`.
- `pnpm check:install` goes through an installation, an update and both ways back on a throwaway machine.

## When something goes wrong

### Restore

For when the machine, its disk or the database is lost, or when something was destroyed and you need to go back to before. It takes a few minutes, and longer with many files.

You need the folder of the backups and your copy of `infra/.env`. If you replaced keys or passwords since the moment you go back to, you need the `.env` of that time.

1. **Tell the Owners** that ChurnGrid is down, and from which moment on work may be lost.

2. **On a new machine, or when the disk with Docker's data was replaced**, make sure that any old machine is off and stays off: two installations must never write to one folder. Get the same release, and put your copy of `.env` into `infra/`. Connect the folder of the backups, and correct `CHURNGRID_BACKUP_FOLDER` if it is somewhere else now. Do not start ChurnGrid yet, and go on with step 3.

   **On the same machine**, first check that the backups can be used. This also works when ChurnGrid is stopped:

   ```bash
   cg run --rm --no-deps backup points
   cg run --rm --no-deps backup drill
   ```

   Go on if the first shows the moment you need and the second shows `"ok": true`. The drill looks only at the newest moment. If its only fault is about audit trails and you are going back to before the damage, go on too. Then stop everything and, if there is room, keep the database as it is now:

   ```bash
   cg down
   docker run --rm -v churngrid_postgres:/from:ro -v "${PWD}:/to" alpine tar -czf /to/database-before.tgz -C /from .
   ```

   That file is not encrypted. Keep it somewhere safe, and delete it when all is well.

   **The next commands delete the database from this machine for good**, and the files too if you give the last one. Give that only if the files are lost or damaged as well:

   ```bash
   docker volume rm churngrid_postgres churngrid_backup-scratch
   docker volume rm churngrid_storage
   ```

3. Put everything back:

   ```bash
   cg run --build --rm restore
   ```

   To go back to a certain moment, give it in UTC. You get the last marked moment before it. The word stands there twice on purpose: the program, then what it should do.

   ```bash
   cg run --build --rm restore restore 2026-12-28T14:30:00Z
   ```

4. On a new machine, let the name lead to it. Then start ChurnGrid. On Linux `./churngrid install` does that too, and notes which release it is:

   ```bash
   cg up -d --build
   ```

5. **Check that it worked.** Sign in, which everybody has to do again. Look at the audit trail for the newest entry, and open a client. Give `cg ps` after ten minutes: `backup` is healthy again. Then tell people what has to be done again.

6. **Check what ChurnGrid did again.** `restore` printed how much had been written down after the moment it went back to. Before the worker does anything else, it compares that with the database, and does it again. Give `./churngrid check`, or `cg logs worker` on Windows or a Mac. The worker works, and its line `went-back` has the numbers. If not, or if `restore` found no list, go on with [After a restore](#after-a-restore). Then ask each Owner to open the page Installation and decide who gets in again.

   If you kept the files, fingerprints from after that moment are still there. So `audit-chain-changed` is written once, within the first hour, and "Check the chain" shows a change for two days. That is expected. Another `audit-chain-changed` after the first hour is not: treat it as [a suspected break-in](#a-suspected-break-in).

Nothing is overwritten: the command stops if there is a database already. If that is one that you started by mistake or restored to the wrong moment, give `cg down`, then `docker volume rm churngrid_postgres churngrid_backup-scratch`, and restore again. That deletes it for good. If a restore fails half way, give it again.

### After a restore

An earlier backup does not know what happened after it. ChurnGrid compares it with the list that it keeps outside the database. Until that is done nothing is copied, scored, sent or deleted, API keys are refused, and nobody can read, change, copy or download anything, not even an Owner. Somebody who was removed since can be an Owner again until then, and whoever was erased is back in the records. People can sign in, and are told what it waits for. Nobody can join. An Owner of the organisation that runs ChurnGrid also sees which part does not work, and why. Usually it takes a few minutes, and then everything opens by itself.

| Since the backup                                      | After the restore                                                                                                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Somebody was erased                                   | Erased again, under the same name, such as ERA-003. If the question was made after the backup, the page Installation shows an Owner what to erase by hand                                  |
| Somebody was removed or suspended                     | Suspended, until an Owner decides. Only the last Owner still gets in, and the page says so                                                                                                 |
| An API key or a directory token was closed            | Closed, until an Owner decides                                                                                                                                                             |
| An invitation was withdrawn, or used                  | The links of all open invitations end, because nothing says which still count. An Owner sends them again from the page Team                                                                |
| The deletion of a workspace or organisation was asked | Waits again, with all of its 30 days                                                                                                                                                       |
| Such a deletion was cancelled                         | Is cancelled                                                                                                                                                                               |
| Its 30 days were over and the removal had begun       | Goes on at once, and removes everything for good. The backup of the database has the organisation's key again, so the list can be read. Without the key only the names of the files can be |

Each Owner sees under **Installation** what came back, and keeps all of it out with one press or lets one in again. The audit trail says what was done and why.

**If the worker says that the list is missing or cannot be opened**, nothing goes on until you say so:

1. **Look for the list first.** It is in `notes/` in the folder of the backups. If you have another copy of that folder, copy what is missing into it, and [restore](#restore) again. If it cannot be opened, check that `CHURNGRID_KEY` in `infra/.env` is the right one, and that you went back with the release that made the backup.
2. If there is no more of it, go on with what there is:

   ```bash
   cg exec worker node main.mjs go-on
   ```

   It does again what it can read. The rest counts as unknown, and every Owner is told so on the page Installation.

3. **Do the rest by hand.** Compare with the audit trail that somebody downloaded, or with your own notes: people who were suspended or removed, API keys and directory tokens that were closed, whoever was erased, and workspaces or organisations that were being deleted, or whose deletion was cancelled.
4. Ask the Owners to press **It is checked** when that is done.

**What is never on the list**, and always has to be done again by hand: changed passwords, roles and settings, records that another system had asked to throw away, and directory tokens that were removed before the release that began the list. A list also lags like the backups: if the machine is lost, the last two minutes of it can be lost too.

### A drill that failed

The file in `drills/`, or `faults` in the logs, says why. After each repair, give `cg exec backup node main.mjs drill` again.

| What it says                                             | What to do                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| There is no room for a drill                             | Free some room, or move Docker's data to a larger disk                                                                                                                                                                                          |
| A drill is running already                               | Wait. If none is, `cg restart backup` clears it away                                                                                                                                                                                            |
| There is no backup of the database here                  | Just after the start, or after you chose a new folder: wait for `backup-base-made`. Otherwise it is the wrong folder, or its disk is not connected                                                                                              |
| Nothing here leads to that moment                        | A part of the log is missing. A new full backup begins by itself. Wait for `backup-base-made`                                                                                                                                                   |
| … could not be opened                                    | `CHURNGRID_BACKUP_KEY` was changed, or that one file is damaged. If the key is right, check the disk, move only the file that it names out of the folder, and give the command again. It then takes an earlier full backup or an earlier moment |
| None of the moments was written with this key            | `infra/.env` is not the one that these backups were made with. Look for the right one before anything else                                                                                                                                      |
| The fingerprints of the audit trails are missing or old  | `cg ps`: the program `worker` makes them every hour. Then `cg logs worker`                                                                                                                                                                      |
| Audit trails are gone or do not match their fingerprints | [A suspected break-in](#a-suspected-break-in), unless you have just gone back to an earlier moment                                                                                                                                              |
| Tables have lost the rule that keeps organisations apart | Do not restore from this backup. Ask whoever supports your installation, because the running database may have the same fault                                                                                                                   |
| The database did not reach …, or anything else           | Try again after the next `backup-base-made`. If it fails again, keep the file from `drills/` and ask whoever supports your installation                                                                                                         |

### A lost key

**If you still have the running installation**, nothing is lost. Copy `infra/.env` to a safe place now.

**If `infra/.env` is gone but the programs still run**, change nothing: no `cg up`, no `cg down`, no restart. The values are still in the containers. `cg` does not work without the file, so use `docker`:

```bash
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' churngrid-api-1 churngrid-worker-1 churngrid-postgres-1 churngrid-backup-1 churngrid-engine-1 churngrid-reader-1 churngrid-guard-1 churngrid-front-1
docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' churngrid-backup-1
docker port churngrid-front-1
```

**Save everything that these print in your password manager first.** Then write these into a new `infra/.env`, each value between single quotes:

- each line that begins with `CHURNGRID_`, except `CHURNGRID_DATABASE_URL`, `CHURNGRID_PRIVACY_URL`, `CHURNGRID_AT_ONCE`, `CHURNGRID_RELEASE`, `CHURNGRID_MIGRATIONS` and `CHURNGRID_FONTS`
- `CHURNGRID_APP_PASSWORD`, which is the part of `CHURNGRID_DATABASE_URL` between `churngrid_app:` and `@`
- `CHURNGRID_PRIVACY_PASSWORD`, which is the part of `CHURNGRID_PRIVACY_URL` between `churngrid_privacy:` and `@`
- `CHURNGRID_ADMIN_PASSWORD`, which the database calls `POSTGRES_PASSWORD`
- `CHURNGRID_OWNER_PASSWORD`, which no program keeps. Any new one works, because each start sets it again: `openssl rand -hex 24` makes one
- `CHURNGRID_BACKUP_PASSWORD`, which the backups call `PGPASSWORD`
- `CHURNGRID_BACKUP_FOLDER`, which the second command shows beside `/backup`
- `CHURNGRID_READS_AT_ONCE`, which the reader calls `CHURNGRID_AT_ONCE`, if it is not 2
- `CHURNGRID_HTTP_PORT` and `CHURNGRID_HTTPS_PORT`, if the third command shows others than 80 and 443

Then give `cg --dry-run up -d`, which changes nothing. If it says "Recreate" for any program, a value is wrong: correct it first. `prepare` always starts again. Then copy the file to your password manager and give `cg up -d`.

**If `CHURNGRID_KEY` is gone for good**, nobody can open the passwords of sources, the files, the models or anybody's second step. There is no way around that. What is left is readable in the database: scores, reasons and the audit trail. Take those out:

```bash
docker run -d --name old-database -v churngrid_postgres:/var/lib/postgresql postgres:18-alpine
docker exec old-database pg_dump -U postgres -f /tmp/churngrid.sql churngrid
docker cp old-database:/tmp/churngrid.sql .
docker rm -f old-database
```

If `docker ps` shows `churngrid-postgres-1`, leave out the first and the last line and use that name in the others. Look into the file. Then make [new secrets](#2-make-the-secrets) and a [new empty folder](#1-make-the-folder-for-the-backups) for the backups, give `cg down --volumes`, which deletes the old database and files for good, and go on with [starting it](#3-start-it).

Tell the Owners that everybody needs a new account and that every source has to be added again.

**If `CHURNGRID_BACKUP_KEY` is gone** and the installation runs, put a new one into `infra/.env` and the copy in your password manager, make a [new empty folder](#1-make-the-folder-for-the-backups) for the backups, and give `cg up -d`. New backups begin at once. The old ones cannot be opened by anybody.

### A suspected break-in

Signs of one are an alert about the audit trail, sign-ins that nobody recognises, or a computer with access that was stolen.

**If a stolen computer was only used to open ChurnGrid**, its owner chooses a new password with "Forgotten password". That signs them out everywhere and forgets the browsers that they trusted. They also remove the computer's passkey under "Your account". Without email, an Owner presses "Remove" beside their name on the page Team. Then read in the audit trail what was done since the theft. Go on below only if something was, or if the computer held `infra/.env` or a way into this machine.

1. **Close the door.** `cg stop front` keeps everybody out, you as well. Scoring by the clock goes on. Leave the rest running, because its memory and logs are evidence.
2. **Keep the evidence.** Save the logs with `cg logs --no-color > logs.txt`, and copy them and the folder of the backups to another place. The backups also hold a fingerprint of every audit trail for each hour.
3. **Let only yourself back in.** In the firewall in front of the machine, allow ports 80 and 443 only from your own address. Then `cg start front`. A firewall on the machine itself, such as `ufw`, does not stop ports that Docker opens. If there is no such firewall, leave `front` stopped, and use `cg up -d --scale front=0` in step 5. Do first what needs no browser, then `cg up -d front`, and do the rest at once.
4. **Find out what happened.** "Check the chain" on the page Audit trail shows whether it is whole. The trail also lists every sign-in with its address, every key that was made and every download.
5. **Replace every secret** that may be known. Whoever has read `infra/.env` knows all that are in it. Keep the old file in your password manager with today's date until the backups from before have expired, 35 days: they open only with the keys and passwords of their time. This makes a full new set beside it, to take the values from:

   ```bash
   docker run --rm -it -v "$PWD/infra:/infra" node:24-alpine node /infra/first-run.mjs --file /infra/.env.new
   ```

   | What                                                                                                                                   | How                                                                                                                       |
   | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
   | `CHURNGRID_OWNER_PASSWORD`, `CHURNGRID_APP_PASSWORD`, `CHURNGRID_PRIVACY_PASSWORD`, `CHURNGRID_BACKUP_PASSWORD`, `CHURNGRID_S3_SECRET` | The new values into `infra/.env`                                                                                          |
   | `CHURNGRID_TOKEN_PRIVATE_KEY` and `CHURNGRID_TOKEN_PUBLIC_KEY`                                                                         | The new values into `infra/.env`, always both together                                                                    |
   | `CHURNGRID_ADMIN_PASSWORD`                                                                                                             | `cg exec postgres psql -U postgres -c '\password postgres'`, and the same one into `infra/.env`                           |
   | `CHURNGRID_KEY`                                                                                                                        | Move the old one to `CHURNGRID_EARLIER_KEY`, and put the new one in its place. See below                                  |
   | `CHURNGRID_BACKUP_KEY`                                                                                                                 | The new one into `infra/.env`, with a [new empty folder](#1-make-the-folder-for-the-backups) in `CHURNGRID_BACKUP_FOLDER` |
   | The mail server, HubSpot, accounting systems and Amazon                                                                                | New ones from each of them, into `infra/.env`                                                                             |
   | Everybody's session, and browsers that were trusted                                                                                    | `cg exec postgres psql -U postgres churngrid -c 'delete from churngrid.sessions; delete from churngrid.trusted_devices'`  |
   | API keys, webhook secrets, directory tokens                                                                                            | Revoke each and make a new one, under Developers and under Sign-on and SCIM                                               |
   | Passwords of sources                                                                                                                   | Change each at the source, then on its page in ChurnGrid                                                                  |

   Then `cg up -d`, delete `infra/.env.new`, and put the new `infra/.env` into your password manager.

   Within an hour the key of every organisation is protected with the new `CHURNGRID_KEY`. This shows which key protects how many. **Give it before `cg up -d` and write down the name that it shows.** The change is done when it shows a single line with another name. Only then take `CHURNGRID_EARLIER_KEY` out of `infra/.env`:

   ```bash
   cg exec postgres psql -U postgres churngrid -c "select wrapped_by, count(*) from churngrid.org_keys where wrapped is not null group by 1"
   ```

6. **If the machine itself was taken over**, do not clean it. Install on a new one, [restore](#restore) to before it began, and replace every secret there.
7. **Open the firewall again** for everybody.
8. **Tell people.** In the United Kingdom and the European Union, a loss of personal data usually has to be reported within 72 hours of learning of it. Each organisation on the installation decides that for its own data, so tell their Owners at once what you know, and when.

### A stuck queue

Signs are copies, training or scores that stay "Waiting". If the page says that it waits for Companies House or Jev, it waits for their answers: wait too, or switch that step off in the recipe.

1. `cg ps`. `worker`, `engine` and `reader` have to be running. `cg up -d` starts what is not, and `cg logs --tail 100` with its name says why it stopped.
2. See what waits, and why jobs failed:

   ```bash
   cg exec postgres psql -U postgres churngrid -c "select kind, status, count(*), min(created_at) as oldest, max(tries) as tries from churngrid.jobs where status in ('waiting', 'running') group by 1, 2 order by 4"
   cg exec postgres psql -U postgres churngrid -c "select finished_at, kind, problem from churngrid.jobs where status = 'failed' order by 1 desc limit 20"
   ```

3. **One kind is stuck**: `reader` does copies and `engine` does training and scoring. `cg restart engine` or `cg restart reader` is safe. A job that was under way is done again.
4. **One organisation has a great many**: each gets a fair share, so the others go on. Wait.
5. **Jobs are taken over again and again** (`lost` in the logs): the machine has too little memory. `docker stats` shows which program is at its limit.
6. **Check that it worked.** Give the first query again after a few minutes: `oldest` is newer, or the list is shorter. If not, keep what `cg logs --since 1h` shows and ask whoever supports your installation.
7. Do not change rows of the queue by hand. Restarting the worker is always safe: `cg restart worker`.

### Nobody can sign in through the company's provider

1. Ask the provider first. If it is down, wait: whoever is signed in stays so for now.
2. **When company sign-on is required, one Owner can still come in without it.** Each organisation chose who, on the page Sign-on and SCIM. They sign in with their password or passkey and can make company sign-on optional for as long as it takes.
3. Most often a certificate has run out or a secret was replaced at the provider. That Owner puts in the new one on the same page and presses "Test sign-on". The test says which part did not fit.
4. The audit trail lists each refusal with its reason.
5. The clocks of both sides have to agree to about two minutes. `date -u` shows the machine's.

### A wrong version is live

1. Whoever may put versions live opens Versions, then the one from before, and presses "Go back to this version". It asks for a reason and counts from the next score on. If your organisation asks for a second person, the first one asks and the second approves.
2. Press "Score everyone now" on the Overview, so that the lists no longer show scores of the wrong version. Each score says which version gave it, so nothing gets mixed up.
3. Scores that went out in the meantime stay in the history with their version. Tell whoever acted on them.
4. Look at how it came to be live: the audit trail has who, when, the reason and who approved it.

### A request from a regulator

1. **Write down** who asks, for what, by when, and on what legal ground. Check with a call to a number that you looked up yourself that the request is real.
2. **Find out whose data it is.** Each organisation on the installation decides about its own data, and whoever runs ChurnGrid acts for it. Pass the request on to its Owner on the same day, unless the law forbids you to.
3. **Gather only what was asked for:**
   - how a score came about: the client's page has its reasons, the version and the data that it used
   - who saw or changed what: the audit trail, downloaded for that time, with "Check the chain" to show that it is whole
   - how a version was made and tested: its report
4. **Keep what might be needed.** ChurnGrid does not do this by itself, and every night it deletes what is older than the times on the page Privacy. Ask the Owners to set those as long as they go, to erase nothing that the request is about, and to download the audit trail and the scores now. Backups expire after 35 days, so copy their folder if they matter.
5. **Write down what was given**, to whom and when.

## Not there yet

- **A key service of a cloud provider, or Vault, for the master key.** The code for it is there, but an installation cannot use it: `CHURNGRID_KEYS` in `infra/.env` does nothing. The master key is `CHURNGRID_KEY` in that file, and whoever can read the file can read everything.
- **A database or storage of a cloud provider** in place of the ones here.
- **Traces and measures** for a monitoring system (OpenTelemetry). There are only the logs above.
- **Images that are ready to download.** For now each machine builds its own.
- **More than one machine.** The programs are made for it, but nobody has tried it.
