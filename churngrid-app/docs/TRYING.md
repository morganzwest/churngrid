# Trying ChurnGrid

This goes through everything that works today: accounts, workspaces, a team, bringing in data, saying what it means, turning it into facts about each client, training a version that learns who leaves, putting it live, scoring everyone with the reasons, or one client at a time, API keys, connecting HubSpot and the audit trail. It takes about two hours.

You play Marta Ellis, who runs Harbour IT Support, a made-up firm that looks after computers for about 460 small companies in the south of England.

## Start it

You need Docker Desktop open, and a phone with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password or any other). In a terminal, in this folder:

```bash
pnpm install    # once
pnpm sample     # once: writes the firm's files into sample-data/
pnpm try
```

After one or two minutes it says "Ready". These are the three pages you need:

| Page                              | What it is                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------ |
| <http://localhost:53000>          | ChurnGrid                                                                            |
| <http://localhost:53002>          | The emails it would have sent. Nothing leaves your computer. Reload to see a new one |
| <http://localhost:53002/customer> | The firm's own database, with its sign-in and buttons that let time pass             |

To look at a firm that has all of this already, use `pnpm try full` instead. It takes about three minutes more, and says who to sign in as. The six digits are then at <http://localhost:53002/codes>, so you need no phone.

Leave the terminal open. **When it stops, everything you did is gone**, and you begin again at step 1. Use made-up details only.

## The files

`pnpm sample` writes three folders into `sample-data/`. They look like what a firm's own systems export, untidiness included.

| File                      | From                | Rows   | What is untidy about it                                                                                                                       |
| ------------------------- | ------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `clients.csv`             | The client database | 617    | Three clients entered twice, a test client, "Active", "active" and "Live", sectors spelled several ways, contact details that should stay out |
| `contracts.xlsx`          | A shared workbook   | 2,248  | A title above the headings, a price list on a second sheet, and a hidden sheet                                                                |
| `invoices.csv`            | The accounts        | 16,560 | Knows clients by an account code such as `FERN001`, not by the client ID. Names are written differently. Credit notes                         |
| `support-tickets.csv`     | The helpdesk        | 54,154 | Three in a hundred have no client ID                                                                                                          |
| `satisfaction-survey.tsv` | A survey tool       | 1,722  | Only a company name, typed by hand, and one broken line                                                                                       |

The first folder was exported on 27 November 2026, the second on 24 December, and the third holds files with something wrong.

## 1. Make an account

1. Open ChurnGrid and choose to make an account. Organisation `Harbour IT Support`, name `Marta Ellis`, email `marta@harbour.example`, and a password of at least 12 characters, such as four unrelated words.
2. Open the emails page and follow the link. Press "Confirm my email", then sign in.
3. Scan the QR code with your authenticator app and type the six digits.
4. Save the recovery codes. Each one signs you in once if you lose your phone.

**Try to break it:** a password such as `password1234`, a wrong code, the link in the email a second time.

## 2. Make a workspace

Press "New workspace", call it `UK clients`, and create it. ChurnGrid opens the setup guide and asks what you want to know.

You can go two ways from here:

- **The quick way.** Follow the seven steps. "Clients who may leave" is chosen already. Add `clients.csv` and the other files from the first folder, and press "Continue" on each step until you reach "Is it worth using?". Put version 1 live and press "Finish". Then go on at step 8, part 2.
- **The thorough way.** Press "Leave setup" and go on with step 3. It uses the same pages one by one, and says what to look for on each.

**Try to break it:** close the browser in the middle of a step, sign in again and press "Carry on with setup".

## 3. Bring in the files

Go to Sources, press "Add a source", then "Upload a file". Start with `clients.csv` from the first folder. Before anything is copied you see what ChurnGrid makes of it. Check that:

- **Client ID** and **Accounts Ref** hold an ID, **Monthly Fee** a number although it is written `£1,253.45`, and **Client Since** a date with the day first.
- **Contact Email** and **Contact Phone** are not ticked. Contact details stay out unless you ask for them.
- Any type can be changed, and any column left out.

Name it `Clients` and add it. A few seconds later its page shows the columns, copy `v1` and the first shape. Then add the other four in the same way:

| File                      | What you should see                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts.xlsx`          | The headings are on row 4. "Workings" was left out because it is hidden. Two tables. "Renews Itself" is a category, because some say "Monthly" |
| `invoices.csv`            | **Account** holds an ID, although it repeats                                                                                                   |
| `support-tickets.csv`     | The largest, about 8 MB. **Reopened** holds yes or no, and **Rating** is mostly blank, as it is in real life                                   |
| `satisfaction-survey.tsv` | One row had more values than headings and was left out. It says which row                                                                      |

## 4. Bring in newer files

1. Open `Clients`, press "Replace the file" and choose `clients.csv` from the second folder. There is a copy `v2` with 622 rows, and `v1` stays as it was.
2. Do the same for `Satisfaction survey`. Nobody was asked in December, so nothing changed: there is no new copy, and the audit trail says "Synced. Nothing had changed".

## 5. Say what the columns mean

1. Open **Data map** and press "Suggest a data map". The page fills at once, and a few seconds later the other tables have joined. Check that:
   - One row for each client is in `clients`, the ID is **Client ID**, and what happened is the **Leaving Date**: 622 different clients, of whom 166 left.
   - **Leaving Reason** and **Status** are left out, because they are only filled in once somebody has gone.
   - Support tickets and contracts are matched on **Client ID**. Invoices know clients by another number, so they are matched on **Accounts Ref**. The page says how many rows find their client.
   - The survey has no ID at all, so its names wait for you.
   - The price list says nothing about any client, so it stays "Not joined".

2. Press "Review matches" on the survey. 845 of its 910 names are the same apart from capitals or a word such as Ltd, and can be approved together after a warning. The rest were typed with a slip. Press "Approve those together", approve some of the rest, press "Not a match" on one, and undo one under "Approved". Under "Not matched" are the one you refused and nine that ChurnGrid would not guess. Type the client's name to link one.
3. Press "Save data map". It is version 1. Then change something, such as the use of **How They Found Us**. That is a draft: it says whose it is and what it changes, and nothing uses it until it is saved. Save it, and open "First data map" at the bottom to compare the two or to go back.

**Try to break it:** match the invoices on **Invoice No** (it cannot be saved, and says why), choose another ID after you have approved names (they come back when you choose the first one again, and saving the other one says how many it leaves out), or remove a source that the map uses.

## 6. See what is made of it

1. Open **Recipe**. Its steps are worked out from the data map you saved, and are ready after a few seconds. Check that:
   - Six spellings of a sector are merged, across 22 rows. "Show" lists them. Press "Keep apart" on one, and undo it.
   - The joins say how many rows find their client: all of the contracts, 99% of the invoices, 97% of the tickets, and 845 of the 910 names in the survey.
   - Under "Work out new facts", "Show" on any line gives what it comes to for real clients.
2. Press "See the facts". It is what ChurnGrid knows about the clients who are still there, and how many have each fact. Pick one of the eight it lists, and compare it with the files.
3. Switch a step off. Without "Join Contracts", the steps that need the contracts say that they are not used. That is a draft, like a changed data map. Save it with a note, and open "Suggested steps" at the bottom to compare or go back.
4. Change something in the data map and save it. The recipe is made again for the new map, and keeps what you switched off and which spellings you kept apart.

## 7. Train a version

1. Open **Train**. It checks the data by itself, which takes some seconds. There are 579 clients with history, 135 of whom left, and nothing gives the answer away. It also notes that the invoices and the support tickets stop in November, because step 4 brought in newer clients and not those. That does not stop you, and replacing both files with the newer ones settles it. Numbers differ a little with the names you approved in the survey.
2. Leave the three methods ticked, write what is new, such as "First try", and press "Train". It says which method and which pass it is at. It takes about half a minute on a fast computer. Go to another page meanwhile: you are told when it is done.
3. Open the version and read "How good is it?". Check that:
   - Of its riskiest tenth, about 34 of 274 really left, against 8 by chance. That is 34 of the 81 there were to find. A simple rule finds about 15.
   - Each client is counted once for every month of the test, and the page says how many different clients that was.
   - "Is it as good for everyone?" names a group for which this version is less good, or says that none stands out. With so few who left, most groups read "Too few to tell". "Show all" has the numbers of each.
   - The slider under "What can your team handle?" changes both numbers.
4. "What drives it" should name the days since the last contract, slow first replies, late payment and a change in support tickets. **Leaving Reason** and **Status** must not be there. "Where it came from" goes back to every copy, and "Technical detail" has the measures a data scientist would ask for.

**Try to break it:** use **Leaving Reason** as a fact in the data map, save, and open Train again. It says that this gives the answer away, stops training, and offers "Leave it out". Or press "Cancel" in the middle: nothing is saved but a line in the audit trail.

## 8. Put it live, and go back

1. Press "Put live" on version 1. It says what it replaces and asks why. A few words are enough, and they are kept with the version for everyone to read.
2. Switch a step of the recipe off, save it, and train version 2. Put it live: before you agree, it shows how both did in their tests. Then open version 1 and press "Go back to this version".
3. In **Versions**, everything that was live is under "Going live", with who, when and why. Switch on "A second person has to approve each version", and ask to put version 2 live. It waits, and you cannot approve it yourself. Step 12 invites somebody who can.
4. Press "Compare" at the top of **Versions**. It shows both tests next to each other, what each version relies on, and which step you switched off. Press "Score with both" to see who would move to another risk band. Nobody's score changes.
5. Open **History**. "Behind the newest scores" leads from the scores back to the copies of the files. The trained version, the recipe, the data map and the copies open exactly as they were used.
6. Switch the approval off again. It asks for a code from your authenticator app, unless you gave one a moment ago, so that nobody at an open screen can do it.

## 9. See who to contact first

1. Open **Overview**. Everyone was scored when you put a version live, and are scored again after each sync, once a day, and with "Score everyone now". Check that:
   - The heading says how many clients are at high risk. "Contact first" ranks them by what could be lost, so a large client with a smaller chance can come before a small one.
   - There is one square for each client. Point at one, or press Tab and then the arrow keys, and sort them by account manager.
2. Open the first client. "Why" lists what moved the score. The points add up from the starting point to the chance. Under "Source data" and "Related rows" you see what the files say, so compare them with the reasons.
3. Replace a file, as in step 4. The page says that everyone is being scored, and you see the scores of before until it is done. "Stop" leaves those scores as they are.
4. In **Clients**, search, filter and sort. **Scoring runs** has every run, and the scores of each as a file for a spreadsheet.
5. Open **Data health**. It says what is missing, late or not matched, and starts with the fix that would help the scores most. Press "See which" beside a gap: you get the clients it is about, the riskiest first, and a file for whoever fills them in.
6. Open **Reports**. Choose yourself for one of the account managers, look at the email on the right, and press "Send me a test". It arrives where your other emails do. Then stop the weekly digest in **Your account**, and see that the page says so.
7. Open **Score one client**. Look for a client by name, and the answer should be the one of the Overview. Then:
   - Under "New client", press "Fill in an example" and "Score". Write `many` where a number belongs, or empty a field: the first is refused beside its field, the second is scored with a warning.
   - Under "What if", start with a client at high risk and move what pushes the score up most. Nothing of it is kept, and "Asked for one at a time" at the bottom does not have it.
8. In **Scoring runs**, press "Score a file". Make a file with a few made-up rows and the same column names as your clients, with an ID in each. Write `many` where a number belongs in one of them: it is listed as not scored, and the others are scored. Download the scores and open them in a spreadsheet.
9. Open a client and press "Create an action". Or tick a few in **Clients** and create one for each. In **Actions**, start one and finish it: it asks for the day of the contact and how it turned out. The client's **Timeline** then has it beside their tickets, invoices and scores, under a chart of the last 12 months.
10. Open **Revenue forecast**. It adds up what everybody pays and how likely each is to stay. Compare the largest under "move it most" with **Clients**. "How close would it have been?" asks the same version about months that are over.
11. Open **Monitoring** and press "Check now". It says which facts have moved away from what the live version learned from. A move counts once that version is 30 days old, and then a new one is worth training. It never goes live by itself.
12. In **Reports**, open the tab "Monthly report". A report is about a month that is over, and you have only been here today. Press "Score everyone now" once more, then "Date the first scores back" on the page of the [firm's own database](http://localhost:53002/customer). Now make the report, read it, and download the PDF. Compare its figures with the pages they come from.
13. Open **Did it work?**. Nothing can be compared for about 104 days after a contact, so it says how many are still being followed. It also asks for a copy at least once a week, because files are added by hand.

**Try to break it:** give "Score a file" a column that begins with `=` in every row, press "Score everyone now" twice, open an action in two windows and change it in both, or open a client and then look for it in the audit trail. Opening one is written down, because the page shows everything about them.

## 10. Ask something else

1. Open **Question and bands**. Move the line for high risk: the chart and the sentence above it say how many clients would be in each band. Save it, and the Overview counts anew.
2. Under "Question", change a word, such as "leave" into "cancel", and save. It appears on every page. Restore the first version from the list below.
3. Press "New question" under "All questions" and choose "Accounts that may pay late". The setup guide opens for it. The menu says "Accounts" now. The sources are the same, and the data map is new, because each question has its own.
4. Switch between the two with the name of the question, at the top of the menu. Each opens on the page you are on. From one client or one version you go to its list.

**Try to break it:** give a question the name of another one, or change a question in two windows at once.

## 11. Files with something wrong

Use the third folder. ChurnGrid should say what is wrong in words you would send to a colleague.

| File                            | Where                           | What you should see                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clients, a column renamed.csv` | "Replace the file" on `Clients` | "Changed shape". It says which column has gone, which new one holds the same, and in how many rows. It also says that the data map uses it. The last good copy stays in use. Press "It is the same column", and copying goes on. The map needs no change |
| `clients, cut off.csv`          | "Add a source"                  | A quotation mark is never closed, and the line it starts on                                                                                                                                                                                              |
| `clients, with a password.xlsx` | "Add a source"                  | It is an older file or has a password, and what to do about it                                                                                                                                                                                           |

Then try files of your own making: a photo renamed to `.csv`, an empty file, a workbook with ten sheets. Closing the page in the middle of a large upload should also be harmless: choose the same file again and it carries on.

## 12. Connect a database

1. Open the firm's database page. In ChurnGrid, "Add a source", then "PostgreSQL". Copy the host, port, database, user and password across, and press "Test and list tables".
2. It refuses, because nobody it knows has signed the certificate. Copy the certificate into the field that has opened, and test again.
3. Three tables appear. Look at the columns of each, name it `Harbour database`, and add them.
4. Press "Sync now". Nothing has changed, so there is no new copy.
5. On the database page press "Let a week pass", then "Sync now" again. Copy `v2` has the new tickets, invoices and clients. Only rows that changed are asked for.
6. Press "Rename a column", then sync. The source stops with "Changed shape" and keeps its last good copy. Settle it. The column keeps the name it had in ChurnGrid, and "Shape history" says what it is called now.
7. Give the column its old name back, and sync once more. That is a change too, so you are asked again.
8. At the bottom, under "Schedule", choose "Every hour". The page says when the next copy is due, and it is made without you if ChurnGrid is still running by then.

**Try to break it:** a wrong password (five in a row and ChurnGrid stops trying for 15 minutes, so that it cannot lock the account), or `127.0.0.1` or `localhost` as the host.

"MySQL or MariaDB", "SQL Server" and "Amazon S3 or compatible" are there too, but the made-up firm has nothing there. To try one, use one of your own that has an address on the internet and TLS. SQL Server has to be 2016 or later, or Azure SQL. For a bucket at Amazon the form asks for an access key, unless the installation has an identity of its own there in `CHURNGRID_AWS_ACCESS`. Then it asks for a role.

For accounts, choose "Xero" and "Connect with Xero". The same works for "QuickBooks Online" and "Sage Accounting". A page of ours stands in for the real one, and the company on it is made up. Approve it and you are back in ChurnGrid, with 540 invoices to add. The real ones need an app of their own: [what accounting systems do](ACCOUNTING.md).

"Google Sheets" works in the same way. The stand-in asks for the name of a sheet, and gives a made-up one with two tabs, of clients and tickets. The real one needs an app too: [what Google does](GOOGLE-SHEETS.md). For "CSV from a link", paste `https://files.harbour.example/clients.csv`, which is a server on your computer. `semicolons.csv` there has a line above its headings, which ChurnGrid finds by itself. "Change how the file is read" is there for when it is wrong. `sign-in` gives a web page, and is refused as one. Links to servers on the internet are not reached from here.

## 13. Invite somebody

1. In Team, invite `Tom Ashdown`, `tom@harbour.example`, as a Viewer. The email appears on the emails page.
2. Open its link in a **private window**, or you will still be Marta. Choose a password and add a second entry to your authenticator app.
3. Tom can look at things and change nothing, the data map included. As Marta, make Tom an Analyst or an Admin, and see what changes. Tom is signed out at once. As an Analyst, Tom can approve the version you asked for in step 8, or refuse it with a reason. Once Tom approves, everyone is scored with it. Open a client: from another day on, it says that the version has changed and compares no reasons, because two versions cannot be compared fairly.
4. Try to leave as Marta. An organisation always keeps one Owner.

## 14. Connect another system

1. In Developers, create a key called `CRM nightly job` that can score a record. Copy the command it shows into a terminal (Git Bash on Windows). The answer says what the key can do. The Guide tab has this call and all others in Python and JavaScript, and "Try it" sends them from the page. Choose "Score one record now" there, and put the ID of one of your clients in the body. The same score is then in **Score one client**, under "Asked for one at a time".
2. Point at the key and press "Replace". Both keys work now, and the old one says when it ends. Revoke the old one, and the command from step 1 is refused at once.
3. In the Webhooks tab, add `https://hooks.harbour.example:8443/churngrid` for "A source changes shape". It stands for the firm's own system, on your computer. Copy the secret, then point at the webhook and press "Send a test": you see all of what was sent, and what came back.
4. Rename a column of the database as in step 12, sync, and open "Calls". The change is there a few seconds later.
5. Look at the bell at the top right. It says that the columns of the source have changed, and leads to the page where you settle it. If you leave it unread, an email follows about two minutes later.
6. Make a key that can "Send new and changed records" and score a record. In "Try it", choose "Add or change one record", put the ID of a client in it and a new monthly fee, and send it. Score that client again: the value at risk has changed. The page of the source says that something was sent about one record.

**Try to break it:** a key that may only be used from `203.0.113.7`, which is not your address (the answer names the address it came from), or a webhook to `https://192.168.1.20/`, which is in a private network.

## 15. Connect HubSpot

1. In ChurnGrid, open HubSpot in the menu and press "Connect HubSpot". A page that stands in for HubSpot opens, on your computer. Leave the account number as it is and press "Approve". You are back in ChurnGrid, connected to a made-up account.
2. Press "Add a record type", choose Company and the question it answers. The list of properties comes from the made-up account. Choose `Client ID`, and save.
3. Make a second workspace and connect the same account number there. It is refused, because an account belongs to one workspace.
4. Go back to the first workspace. Under the button with three dots, disconnect it. Connect again, and what you set up is still there.
5. Open <http://localhost:53002/hubspot/workflow>, which stands in for a workflow in HubSpot. Type the ID of a client, such as one from the page of a client in ChurnGrid, and press "Send". It shows what the workflow is told: the same chance, risk and main reason as on that page. Back in ChurnGrid, the record is under "Recent evaluations".
6. Send an ID that does not exist. `FAIL_CONTINUE` means that the workflow carries on without an answer, and ChurnGrid says why.
7. Open Sources, press "Add a source" and choose HubSpot. There is nothing to fill in. Press "List tables", and add all four: about 240 made-up companies, with contacts, deals and tickets that say which company they belong to. Send another record as in step 5, and press "Sync now". The copy `v2` has one company more, and only what changed was read.

## 16. Answer somebody who asks what you hold

1. Open the page of a client and press "Export or erase". Privacy opens with its ID filled in.
2. Press "See everything held". It says how many rows, scores and actions there are, and "Download" gives you all of it in one file.
3. Press "Erase". Read what will be erased, what stays and what is still for you to do. Type the ID and confirm. Under "Requests to erase" there is now an `ERA-001`, first with the ID and then, once it is done, without. The bell says when that is.
4. Look for the client everywhere: Clients, Scoring runs, Actions, Find. Press "Sync now" or bring in the same file again, and it stays away. The copy says that a record was erased. So does a monthly report that named the client, which has a new fingerprint.
5. The version that learned from it now says by when it has to be replaced.
6. In the file of the clients, add two rows for somebody new, one with the ID `X-7` and one with `X-07`, and replace the file. Then erase `X-7`. ChurnGrid asks whether `X-07` is the same client. Say that it is somebody else, and it stays.
7. Now write `x 007` in the file as well, and replace it again. That row is left out, and Data health says so. Under Privacy, "Let one in" takes the ID as the file writes it. Replace the file once more, and the new copy has it.
8. Make up a client over the API, as in part 14: `PUT /v1/tables/clients/records/TRY-1`, with the name of your own table. On the page of its source, an Owner or Admin sees that one record is in no copy yet, and can press "Discard 1 record". It is gone from Clients and from every run, and you can send `TRY-1` again.

**Try to break it:** type a name instead of an ID, type another ID to confirm, keep scoring runs for a shorter time than before, or score the erased client in **Score one client**.

## 17. Read the audit trail

Everything above is in it. Search, use the Filter button, and open an entry. "Check the chain" works out every fingerprint again, and "Download" gives you the same entries as a file. The second tab has sign-ins and team changes.

## 18. Your account and the look of it

Click the person at the top right. Change the colours, see where you are signed in, choose which emails you get, make new recovery codes, and add a passkey if your computer has a fingerprint reader or a PIN. Make the window narrow, or try the whole thing by keyboard alone.

## What is not there yet

- **Your own time zone.** "02:00" is UK time for everybody.
- **Most settings.** Company sign-on and the directory are built, but need a domain, an identity provider and an address that it can reach from the internet.
- **Real emails.** They only appear on the emails page.
- It keeps nothing after it stops when it is started with `pnpm try`.

## What to look out for

The most useful things to write down are a sentence you had to read twice, a moment when you did not know what to do next, anything slow, and anything the data clearly says that ChurnGrid got wrong.

---

## What is hidden in the data

_Leave this until you have trained a version, if you would like to judge it fairly._

Each client was simulated month by month. Something happened to them first, and only afterwards did it show in the tickets, invoices or surveys. By 27 November 2026, 154 clients had left:

| Why they really left                                     | Clients | Where it shows                                                                        |
| -------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| A bad spell of service                                   | 63      | More tickets, slower first replies, reopened tickets, lower ratings and survey scores |
| They were trying out another firm                        | 23      | Hardly any tickets, and no answer to surveys                                          |
| Money was short                                          | 20      | Invoices paid weeks later, and fewer people covered                                   |
| Their account manager, Callum Reid, left on 13 June 2025 | 9       | "Manager Since" in the months after that                                              |
| The price rise of April 2025                             | 5       | The monthly fee                                                                       |
| No particular reason, or a company that closed           | 34      | Nowhere. Nobody could have known, so no model should claim to                         |

People mostly leave when a contract is about to end, and small clients leave more readily than large ones. Two things are traps. **Leaving Reason** and **Status** are only filled in once somebody has gone, so a model that uses them is cheating, and ChurnGrid has to notice. **How They Found Us** and **Payment Method** mean nothing at all.

A simple model that learns from the first two years and is tested on the months after puts just over half of those who then left into its riskiest tenth. The page of a version counts in another way, each client once for every month of the test, and finds about four in ten there. The two cannot be compared directly.
