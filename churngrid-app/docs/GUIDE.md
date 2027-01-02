# Using ChurnGrid

This page goes through what people do with ChurnGrid, task by task. It speaks of clients who may leave. The other questions, such as accounts that may pay late, work the same way with their own words.

To try each step with a made-up firm, follow [Trying ChurnGrid](TRYING.md). For what is behind the numbers, read [How it works](HOW-IT-WORKS.md).

## Find your task

| You are                                         | You mostly need                                                                                                                               |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **An account manager**, who looks after clients | [See who to contact first](#see-who-to-contact-first), [Read a score](#read-a-score-and-its-reasons), [Decide what to do](#decide-what-to-do) |
| **A head of a team or a firm**                  | [See whether it helped](#see-whether-it-helped), [Look ahead at the money](#look-ahead-at-the-money)                                          |
| **An analyst**, who knows the data              | [From the first table to a live version](#from-the-first-table-to-a-live-version), [Keep it right](#keep-it-right)                            |
| **A developer** with a system to connect        | [Score from another system](#score-from-another-system)                                                                                       |
| **The person who answers for personal data**    | [Tell somebody what you hold](#tell-somebody-what-you-hold), [Erase somebody](#erase-somebody)                                                |

An Owner or Admin invites you, on the page **Team**. The email has a link that works once and lasts 7 days. You choose a password and set up a second step, such as an app on your phone. Your role says what you may do:

| Role                | May                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Viewer**          | Look at clients, scores, versions and history                                                                 |
| **Account manager** | The same, and score one client and work on actions                                                            |
| **Analyst**         | The same, and bring in data, train a version, put it live and read the audit trail                            |
| **Admin**           | The same, and change the question, the risk bands, the connections, the keys and the team, and erase a client |
| **Owner**           | Everything an Admin may. Only an Owner can make somebody else an Owner                                        |

What you may not do is greyed out and says who can, or is not shown.

## See who to contact first

1. Open **Overview**. Its heading says how many clients are at high risk.
2. Look at **Contact first**. It is sorted by value at risk, so a large client with a smaller chance can come before a small one with a larger chance.
3. That list covers every client. For yours alone, open **Clients** and filter it by your name, if your data says who looks after whom. You can also search it and sort it.

**Value at risk** is the chance, times the monthly fee, times the months of the contract. Use it to put clients in order, and not as a sum that you will lose.

You can also get your own riskiest clients by email once a week. An Owner or Admin chooses who gets it, under **Reports**. You can stop yours in **Your account**.

## Read a score and its reasons

Open a client. At the top is the chance to leave within so many days, such as 40%. **Read it as: of 100 clients like this one, about 40 leave and 60 stay.** It is not a verdict on this client.

Under **Why** is a list of facts, each with points. The points start from what is usual among your clients and add up to the chance. Points that push it up are red, and points that push it down are blue.

- **A reason is not a cause.** "Few tickets: +6" says that clients with few tickets left more often. Sending them more tickets would not keep them. Ask yourself what may be behind it.
- **"What changed"** compares today with the score before. It is often the best start for a call.
- **Check the facts.** Under **Source data** and **Related rows** is what your own files say. If a fact is wrong there, the score is wrong too. Correct it in the system it came from.
- **You may know something that ChurnGrid does not**, such as a talk last week or a new owner. Then trust what you know.
- **"Not in the scoring run"** means that this score is old. The client may have left already, or is not in the data any more.

High, medium and low are only names for ranges of the chance. An Owner or Admin sets where they begin, under **Question and bands**.

## Decide what to do

1. On the page of a client, press **Create an action**. To make one for several, tick them in **Clients**.
2. Choose what to do: call the client, book a service review, offer an early renewal, fix open service issues, or review the price. Give it to somebody, with a date.
3. Find yours under **Actions**, with **Only mine**. Start one when you begin. If you have called already, create the action and finish it straight away.
4. Once it is done, finish it. **Say on which day you were in contact.** Say how it turned out as well, or add that later, when you know.

The day matters most, because everything after it is counted from there.

## See whether it helped

**Did it work?** puts each client you contacted beside up to three who had about the same chance, whom nobody had contacted. Then it compares how many left.

It needs time and numbers: about 104 days after a contact, at least 30 contacts, and at least 10 clients who left among all of them, contacted or not. A second contact with the same client within the 90 days does not count. Whether a client left is read from your data, and not from what you chose when you finished the action. Until then it says "Too early to say". After that it says one of three things:

- **Linked to a better result.** More of those you contacted stayed.
- **Linked to a worse result.** Fewer stayed. Often people had called those whom they already knew to be unhappy.
- **No clear difference.** It may still have helped, by less than these numbers can show.

It says "linked" on purpose. You chose whom to call, so this is a fair comparison and not a proof. The page says how it chose, and what it left out. **Wait until two months in a row say the same before you change anything.**

It works best when your data is copied at least once a week.

## Look ahead at the money

**Revenue forecast** says what today's clients are likely to pay you each month for the next six months. It leaves out new clients and new prices. The shaded range should hold the true figure [8 times in 10](HOW-IT-WORKS.md#what-8-times-in-10-means). "How close would it have been?" asks the same version about months that are over.

**Reports** has a monthly report of two pages, as a PDF, for people who do not use ChurnGrid.

## From the first table to a live version

This needs an Analyst, an Admin or an Owner. A new question opens a setup guide with seven steps. You can leave it and come back.

1. **Purpose.** Say what you want to know, and how many days ahead.
2. **Connect.** Press **Add a source**. Begin with the table that has one row for each client, **with those who have left still in it**. ChurnGrid learns from them. Then add what says something about them: contracts, invoices, tickets. If you keep them in a shared sheet, [connect the sheet](#connect-a-shared-sheet).
3. **Map.** Press **Suggest a data map**. Check three things: which column is the ID, which one says that a client left and when, and how each other table finds its client. Names typed by hand wait under **Review matches** until a person has looked at them.
4. **Prepare.** The recipe is worked out for you. Press **See the facts** and compare one client with your files.
5. **Check.** It stops you if there is too little history, or if [a column gives the answer away](HOW-IT-WORKS.md#what-a-leak-is). Press **Leave it out** for such a column.
6. **Train.** With a firm of some 600 clients it takes about half a minute.
7. **Result.** Read **How good is it?** before anything else.

Then decide. Compare what it found with what you would find by chance and by a simple rule. If you would act on it, press **Put live** and write why. Everyone is scored at once. If a version says **Too few to judge**, nobody could test it. You can still put it live, but you confirm that first, and its scores say so everywhere. If a newer version turns out worse, open the old one and press **Go back to this version**.

A version that is no better than guessing cannot go live. Most often this means that what makes your clients leave is not in the data yet.

## Connect a shared sheet

There are two ways. Both are copied by themselves, as often as you choose, and neither changes the sheet.

- **Google Sheets** is the better one, because the sheet stays as private as it is now. Under **Add a source**, choose **Google Sheets** and press **Connect with Google Sheets**. Sign in at Google and choose one sheet. ChurnGrid sees that one and nothing else in your Drive. Google's page says that ChurnGrid may also change the files you choose, because Google has no narrower permission. It never does. This was [never tried with a real Google account](GOOGLE-SHEETS.md), and whoever runs ChurnGrid for you has to set it up first.
- **CSV from a link** takes any address that starts with `https://` and gives a CSV without a sign-in. Paste it and press **Read the file**. **Whoever has such a link can read the file**, so do not use one for a sheet with personal data if you can connect the sheet instead.

Put the headings in one row, and keep the names of the tabs and columns. If one is renamed or goes missing, ChurnGrid stops copying and says what to do.

## Keep it right

- **Data health** says what is late, missing or not matched, and starts with the fix that would help the most.
- **Sources** has a schedule for each database, service or link: every hour, day or week, or by hand. A file has to be replaced by a person.
- **Monitoring** says whether your data has moved away from what the live version learned from, and whether past chances came true. It can suggest a new version, and train it if you allow that. It never puts one live.
- **Installation** says whether every part of ChurnGrid works, how old the last backup is and which release runs. Only Owners see it, and only in the organisation that was made first. After ChurnGrid went back to an earlier backup, it also shows the Owners of every organisation who had been shut out since, and they decide who gets in again.
- **History** leads from any score back to the version, the recipe and the copies of the data behind it.

## Score from another system

An Owner or Admin makes a key under **Developers**, with only the permissions that the system needs. It is shown once, and ends after 30, 90 or 365 days. Then ask from a terminal, with your own address and the ID of a client:

```bash
export CHURNGRID_API_KEY="cg_…"
curl https://churngrid.example/v1/goals/clients-who-may-leave/scores \
  -H "Authorization: Bearer $CHURNGRID_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"record_id": "C-1035"}'
```

The **Guide** on that page has this call and every other, in `curl`, Python and JavaScript, with the names of your own questions. **Try it** sends one from the page. You can also:

- send a client that is in no source yet, and get a score for it,
- send up to 100,000 at once, and fetch the scores when they are ready,
- say what has changed about a client before the next copy,
- have ChurnGrid call you when a client reaches high risk (a webhook),
- ask from a workflow in HubSpot. This was [never tried in a real HubSpot account](HUBSPOT.md).

Without a program, press **Score a file** under **Scoring runs**.

## Tell somebody what you hold

This needs an Owner or Admin.

1. Open **Privacy**, or press **Export or erase** on the page of the client.
2. Press **See everything held**. If other IDs are written nearly like this one, such as 123 and 00123, say for each whether it is the same client or somebody else. Then it lists the rows, scores and actions.
3. Press **Download**. You get everything in one file. It holds personal data, so think about where you keep it.

## Erase somebody

This needs an Owner or Admin. **It cannot be undone.**

1. As above, but press **Erase**. ChurnGrid looks for everything first, and asks the same about IDs that are nearly like this one. Whoever you call somebody else is left alone.
2. Read the list: what will be erased, what stays, and what is still for you to do.
3. Type the ID, and confirm. Under **Requests to erase** there is now a reference such as `ERA-001`. Keep it with the letter that asked for this.

Two things reach further than this one client. Files that were scored in the last week and have the client in them are deleted whole. Monthly reports lose the lines about them, and get new figures.

What stays, and why:

- **The ID, in the audit trail.** It shows that you erased them. If your IDs are names or email addresses, those stay readable there.
- **Versions that learned from them.** They hold patterns and no rows, but have to be replaced within 30 days.
- **Backups**, normally for 35 days.

**Still for you to do:** delete them in your own systems, in HubSpot, and in files that people downloaded. If the source still has them, ChurnGrid leaves them out of later copies.

It also leaves out anybody who comes later with nearly the same ID, because that is most likely the same client. **Data health** says how many rows that was. If it is somebody else, press **Let one in** under **Privacy**.

**Clients that were only made up**, to try the API, need no erasing. Open the page of the source under **Sources** and press **Discard**. It names the clients that another system has sent and no copy has, and then deletes them with their scores. Read the list first: somebody real who is not in your source yet is in it too. Nothing is blocked, so the same ID can be sent again.

Everything else is deleted when it is old enough. **Privacy** says after how long, and an Owner or Admin can change it.

## Delete a workspace or the organisation

Only an Owner can do this.

1. Download what you want to keep, the audit trail as well.
2. For a workspace, open **Question and bands** and the tab **Workspace**. For the whole organisation, open **Team** and go to the end of the page. An organisation with no workspace has the button under **All workspaces**.
3. Press **Delete**, and read what goes and what stays. Type the name, confirm, and give a code if you are asked for one.

**It closes at once.** Nothing is copied, scored or sent any more, and API keys and HubSpot get no answer. People can still look at everything and download it. Every page says on which day it will be gone.

**For 30 days an Owner can cancel,** with the button in that message. Then everything goes on as before. If ChurnGrid was switched off for some of those days, it waits for that much longer.

**After that it is removed for good:** every row, file, password and key, with the audit trail of the workspace. Approvals that you gave to an accounting system, Google or HubSpot are handed back first. The organisation's own audit trail keeps who deleted the workspace, and when. If the organisation goes, so do its trail, its encryption keys and the accounts of people who belong to no other one.

**What stays:** everything in your own systems, files that people downloaded, and backups, normally for 35 days. Destroying the keys makes the files in the backups unreadable only once the backups of the database, which have those keys too, have expired as well.
