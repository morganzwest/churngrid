# What the accounting systems do, and what still has to be tried

Written on 28 December 2026 from public documentation. **Nothing here has been tried with a real account.** ChurnGrid's part was built against stand-in servers of our own (such as `packages/testing/src/xero.ts`) that behave as described below, and every company in them is made up. Each section ends with what a person with a test company still has to try.

## What ChurnGrid does

- Whoever runs an installation makes an app of their own at the service, and puts its ID and secret in `CHURNGRID_BOOKS_APPS` (see [Setting it up](#setting-it-up)). Without one, the dialog says that nobody can connect that service here.
- An Owner, Admin or Analyst presses "Connect with …" and approves ChurnGrid over there. No password or key is typed into ChurnGrid. What comes back works once, for the same person, in the same workspace, for half an hour.
- The tokens are sealed, and renewed when they are about to end. A renewal waits for any other of the same approval, because a refresh token may work only once.
- Every copy reads all sales invoices. They come up to a thousand to a call, so whatever was changed or deleted over there shows in the next copy. If invoices are removed while they are read, the copy stops, and one that was due by itself is tried again. Only if one is removed and another is added in the same minutes can one be missing, until the next copy. If the reader is busy, the invoices wait for it, and are not fetched twice. There is no hourly schedule, because these services allow only so many calls in a day. More than 500,000 invoices are refused.
- Every service gives the same table, "Sales invoices": `invoice_id`, `invoice_number`, `contact`, `contact_number`, `invoice_date`, `due_date`, `paid_date`, `amount`, `currency` and `status`, which is Paid or Unpaid. An invoice that is partly paid is Unpaid. Drafts, bills, and what was deleted or made void are left out.
- A service sends more than that, such as a contact's address or bank details. The worker throws it away as it reads, and it is never stored.
- Once a day ChurnGrid looks whether the approval still stands. If not, the source says so and is not copied by itself any more.
- Removing the source deletes the tokens, and takes the approval back over there too, unless another source of the installation uses the same company. An approval that ChurnGrid could not use, because somebody ticked two companies in Xero, stays there until somebody takes it back. ChurnGrid keeps no keys to it.
- Only reading calls leave for these addresses. The one way out (`packages/egress/src/client.ts`) refuses any other before it is sent, except the one that takes the approval back. The outbound guard cannot do that, because what passes through it is encrypted.

## Setting it up

`CHURNGRID_BOOKS_APPS` holds one app for each service, as JSON. The API and the worker need it. Keep it with the other secrets.

```json
{
  "xero": { "id": "…", "secret": "…" }
}
```

The address to come back to, which every service asks for, is that of the installation followed by `/books/connected`.

## Xero

[Xero's pages for developers][xero] do not open for a program, so most of this comes from the descriptions of its API that Xero itself [publishes on GitHub][xero-openapi].

| Question           | Answer                                                                                                                                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval           | OAuth 2.0 at `login.xero.com/identity/connect/authorize`, and tokens from `identity.xero.com/connect/token`                                                                                                             |
| Permissions        | `offline_access`, `accounting.invoices.read` and `accounting.contacts.read`. Apps made since 2 March 2026 get these narrower ones instead of `accounting.transactions` ([questions about it][xero-scopes])              |
| How long it lasts  | An access token 30 minutes. A refresh token 60 days, and each is replaced when it is used                                                                                                                               |
| Which company      | `GET /Connections` lists the companies that were approved. If somebody ticks several, ChurnGrid asks them to approve one                                                                                                |
| Invoices           | `GET /api.xro/2.0/Invoices` with `Type=="ACCREC"` and `Statuses=AUTHORISED,PAID`, up to 1,000 to a page, with the number of pages and of invoices                                                                       |
| Paid when          | `FullyPaidOnDate`                                                                                                                                                                                                       |
| A contact's number | `AccountNumber`, which only the list of contacts has                                                                                                                                                                    |
| Limits             | For each company 5 calls at once, 60 a minute, and 1,000 or 5,000 a day by plan ([limits][xero-limits]). ChurnGrid makes one call at a time and waits as long as Xero says. 100,000 invoices take about a hundred calls |
| Giving it back     | `DELETE /Connections/{id}`, for one company. Taking back the token itself would end every company the person ever approved                                                                                              |

Still to be tried with a test company:

1. Are the names of the permissions right, and does Xero show only invoices and contacts on its page?
2. Is `pageSize=1000` accepted for both lists, and are `order=InvoiceID ASC` and `order=ContactID ASC`?
3. With `summaryOnly=true`, does a contact still have its `AccountNumber`, and an invoice its `FullyPaidOnDate` and `Contact`? Xero says only that it leaves out what is hard to work out.
4. After somebody approves a second time, does `authentication_event_id` in the access token match `authEventId` in the list of connections? ChurnGrid finds the company by it and by nothing else, because the list also holds what the same person approved for other organisations. If the two do not match, nobody can connect.
5. Disconnect ChurnGrid in Xero under "Connected apps". Does the list of connections become shorter, and is the next question for invoices answered with 401 or 403?
6. Is a refresh token that was already used refused at once, or does it work a little longer?
7. Compare 20 invoices with their pages in Xero: some paid late, one paid in two parts, one covered by a credit note, one in another currency, one made void.

[xero]: https://developer.xero.com/documentation/api/accounting/invoices
[xero-limits]: https://developer.xero.com/faq/limits
[xero-openapi]: https://github.com/XeroAPI/Xero-OpenAPI
[xero-scopes]: https://developer.xero.com/faq/granular-scopes
