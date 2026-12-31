# What an outside review needs

Before customers use ChurnGrid, two people who did not build it should look at it: a security tester, and an adviser on data protection (T10.5 of the build plan). This page has what each needs to begin, so that no day is spent on asking.

Nothing has been reviewed from outside yet. The tests in [THREAT_MODEL.md](THREAT_MODEL.md) were written by those who built it.

## The security test

**What to test.** One installation as in [RUNNING.md](RUNNING.md): the front door, the console, the private API, the public API under `/v1`, the directory address under `/scim`, the address that HubSpot calls, company sign-on, the reader, the engine, the guard and the backups. The code is in one public repository, in the folders `churngrid-app` and `churngrid-engine`.

**How.** With the source code and an account of each role. A test from outside only would spend most of its time on what the code shows at once.

**What to prepare:**

- [ ] A machine of its own with an installation, made-up data and nothing else. `pnpm sample` writes the files of a made-up firm.
- [ ] Two organisations, each with two workspaces and one account for each of the roles, so that one can be tried against the other
- [ ] An API key of each kind, a webhook, a directory token, and company sign-on with a test provider
- [ ] A connection to a test database, a bucket, HubSpot's test account, the demo company of an accounting system and a Google account with a made-up sheet
- [ ] A name to call at any hour, and somebody who watches the logs and says afterwards what they saw of the test
- [ ] In writing: what may be tested, from which addresses, on which days, and that load tests and the providers' own systems are out

**Worth the most time**, because a fault there would matter the most:

1. One organisation reaching another's rows, files, models or jobs (T-5, T-6)
2. The way out: internal addresses through a source, a webhook, a sign-on provider or a mail server (T-1)
3. Files and databases that answer with something hostile, and what somebody could do from inside the reader (T-2, T-3)
4. Signing in: SAML and OpenID Connect, the directory, sessions, links in emails, and the first Owner of an installation (T-13, T-16, T-17)
5. Model files that are not what they say (T-9)
6. The rights inside the installation: what somebody has who takes over the API, the worker, the reader or the program that writes the backups

**What to ask for:** a list of findings with how serious each is and how to repeat it, a second look after they are fixed, and a short letter that customers may see.

**When it is done:** nothing serious or critical is open. What is accepted is written down with a reason and a name.

## The review of data protection

**What to read:** section 15.1 of the build plan, which says what is kept, for how long, and what erasing somebody does. Then the documents that are to come with the product, and have still to be written: the list of outside services, the processing agreement and the template for an impact assessment.

**Questions for the adviser:**

1. ChurnGrid acts for its customers. Whoever offers it as a service is their processor. Do the documents say all that this needs?
2. A trained version stays in use for up to 30 days after somebody whose record it learned from was erased. It holds patterns over at least 12 records and no rows. Is that right to do, and is it said clearly enough?
3. Backups keep an erased record for up to 35 days. Is that acceptable, and where does a customer have to be told?
4. The audit trail keeps the ID of an erased record, which then points to nobody. Is that right?
5. A score is about a client, and some clients are sole traders. ChurnGrid suggests and a person decides. Are the terms clear enough about decisions with a serious effect on somebody?
6. Notes can be sent to an outside service that the customer switches on, with names, emails and phone numbers masked as far as they can be found. Is that described honestly, and what does the customer need for it?
7. Which outside services process data where, and which of them need more than the usual contract?

**What to prepare:** those three documents, an installation to look at, with a made-up client who has been exported and erased, and an hour with somebody who knows the code.

**When it is done:** the answers are in the documents, and the adviser has agreed in writing that they fit what the product does.

## Who decides

Finding and paying the two, the dates, and what is accepted: whoever offers ChurnGrid. None of it can be done by those who wrote the code.
