# What the accounting systems do, and what still has to be tried

Written on 28 December 2026 from public documentation. **Nothing here has been tried with a real account.** ChurnGrid's part was built against stand-in servers of our own (such as `packages/testing/src/xero.ts`) that behave as described below, and every company in them is made up. Each section ends with what a person with a test company still has to try.

## What ChurnGrid does

- Whoever runs an installation makes an app of their own at the service, and puts its ID and secret in `CHURNGRID_BOOKS_APPS` (see [Setting it up](#setting-it-up)). Without one, the dialog says that nobody can connect that service here.
- An Owner, Admin or Analyst presses "Connect with …" and approves ChurnGrid over there. No password or key is typed into ChurnGrid. What comes back works once, for the same person, in the same workspace, for half an hour.
- The tokens are sealed, and renewed when they are about to end. A renewal waits for any other of the same approval, because a refresh token may work only once.
- Every copy reads all sales invoices. They come up to a thousand to a call, so whatever was changed or deleted over there shows in the next copy. If invoices or contacts are removed while they are read, the copy stops, and one that was due by itself is tried again. Only if one is removed and another is added in the same minutes can one be missing, until the next copy. If the reader is busy, the invoices wait for it, and are not fetched twice. There is no hourly schedule, because these services allow only so many calls in a day. More than 500,000 invoices are refused.
- Every service gives the same table, "Sales invoices": `invoice_id`, `invoice_number`, `contact`, `contact_number`, `invoice_date`, `due_date`, `paid_date`, `amount`, `currency` and `status`, which is Paid or Unpaid. An invoice that is partly paid is Unpaid. Drafts, bills, and what was deleted or made void are left out.
- Some invoices are Paid and have no `paid_date`, because the service does not say when. Nobody knows how late they were, so "Average days late" leaves them out. They count neither as late nor as on time, and with nothing else that fell due the fact is unknown. An invoice that is Unpaid counts as late up to the day that is asked about. The same goes for any other table with a column that says what is paid. In a recipe that was suggested before ChurnGrid looked at that column, every invoice without a day still counts as not paid. It is put right when a changed data map is saved, and a new version has to be trained after that.
- A service sends more than that, such as a contact's address or bank details. The worker throws it away as it reads, and it is never stored.
- Once a day ChurnGrid looks whether the approval still stands. If not, the source says so and is not copied by itself any more.
- Removing the source deletes the tokens, and takes the approval back over there too, unless another source of the installation uses the same company. An approval that ChurnGrid could not use, because somebody ticked two companies in Xero, stays there until somebody takes it back. ChurnGrid keeps no keys to it.
- Only reading calls leave for these addresses. The one way out (`packages/egress/src/client.ts`) refuses any other before it is sent, except the one that takes the approval back. The outbound guard cannot do that, because what passes through it is encrypted.

## Setting it up

`CHURNGRID_BOOKS_APPS` holds one app for each service, as JSON. The API and the worker need it. Keep it with the other secrets.

```json
{
  "xero": { "id": "…", "secret": "…" },
  "quickbooks": { "id": "…", "secret": "…" },
  "sage": { "id": "…", "secret": "…" }
}
```

The address to come back to, which every service asks for, is that of the installation followed by `/books/connected`.

## Xero

[Xero's pages for developers][xero] do not open for a program, so most of this comes from the descriptions of its API that Xero itself [publishes on GitHub][xero-openapi]. What `summaryOnly=true` leaves out is from the text of the pages themselves, as it was on 2 January 2027.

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
3. With `summaryOnly=true`, does a contact still have its `AccountNumber`, and an invoice its `FullyPaidOnDate` and `Contact`? They should. Xero lists what it leaves out of [an invoice][xero] (`Payments`, `HasAttachments`, `LineItems` and `CISDeduction`) and of [a contact][xero-contacts] (such as its addresses and balances), and none of the three is there. It also says that `FullyPaidOnDate` comes only with invoices that are fully paid. Is there any that is `PAID` and has none?
4. After somebody approves a second time, does `authentication_event_id` in the access token match `authEventId` in the list of connections? ChurnGrid finds the company by it and by nothing else, because the list also holds what the same person approved for other organisations. If the two do not match, nobody can connect.
5. Disconnect ChurnGrid in Xero under "Connected apps". Does the list of connections become shorter, and is the next question for invoices answered with 401 or 403?
6. Is a refresh token that was already used refused at once, or does it work a little longer?
7. Compare 20 invoices with their pages in Xero: some paid late, one paid in two parts, one covered by a credit note, one in another currency, one made void.

## QuickBooks Online

Intuit [publishes its pages for developers][intuit] where a program can read them too, except the reference of the fields. Those come from answers that others have recorded in public.

| Question           | Answer                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval           | OAuth 2.0 at `appcenter.intuit.com/connect/oauth2`, and tokens from `oauth.platform.intuit.com/oauth2/v1/tokens/bearer` ([OAuth 2.0][intuit-oauth])                                                                                                                                                                                                            |
| Permissions        | `com.intuit.quickbooks.accounting`. [There is none that only reads][intuit-scopes], so the approval allows more than ChurnGrid uses. The dialog says so, and ChurnGrid refuses to send anything there but questions                                                                                                                                            |
| How long it lasts  | An access token 60 minutes. A refresh token 100 days since it was last used, and five years at most. Its value changes, and then the one before ends                                                                                                                                                                                                           |
| Which company      | One, chosen there. Its number (`realmId`) comes back with the code. The token fits only that company, so another number typed into the address opens nothing                                                                                                                                                                                                   |
| Invoices           | `GET /v3/company/{number}/query` with `select * from Invoice`, 500 to a page, half of what is allowed, because every line comes with them ([queries][intuit-queries]). They are counted before each page and after the last one. If there are fewer than before, the copy stops and has to begin again                                                         |
| Paid when          | An invoice says only what is still open (`Balance`). The day comes from the latest payment that is linked to it, so all payments are read too, and only their day and their links are used. After each page of invoices the newest payments are read again, for what was paid in the meantime. A credit note is set against an invoice by a payment of nothing |
| Made void          | The invoice stays, with an amount of nothing. ChurnGrid leaves out every invoice of nothing                                                                                                                                                                                                                                                                    |
| A contact's number | There is none in QuickBooks Online, so contacts can only be matched by name                                                                                                                                                                                                                                                                                    |
| Limits             | For each company 500 calls a minute, and 10 a second ([limits][intuit-limits]). ChurnGrid makes one call at a time, and waits a minute when it is told to stop. 100,000 invoices with as many payments take about a thousand calls                                                                                                                             |
| Giving it back     | `POST developer.api.intuit.com/v2/oauth2/tokens/revoke`                                                                                                                                                                                                                                                                                                        |

Sales receipts, which are paid on the spot, are no invoices and are not copied. An invoice that is covered by a deposit on the invoice itself has no payment, so it is Paid without a day, and [left out](#what-churngrid-does) of "Average days late".

Still to be tried with a test company. Keys for development open only Intuit's own test companies at `sandbox-quickbooks.api.intuit.com`, an address that ChurnGrid does not use. Either a person gets keys for production and connects a company of their own, or the address is changed for the trial.

1. Does `orderby Id` work for invoices and payments, and does the order stay the same from page to page?
2. Is `Balance` always there, also when nothing is open?
3. Is `CurrencyRef` there when a company uses only one currency? Without it, the column `currency` is empty.
4. Two people approve ChurnGrid for the same company. Do the first person's tokens go on working?
5. Disconnect ChurnGrid in QuickBooks under "Apps". Is the next question answered with 401, and the renewal with `invalid_grant`? Intuit says that a fault on its own side may be answered with `invalid_grant` too. ChurnGrid cannot tell the two apart. One such answer is enough for it to stop, and to ask somebody to connect again.
6. How long a pause does an answer of 429 ask for?
7. Compare 20 invoices with their pages in QuickBooks: some paid late, one paid in two parts, one covered by a credit note, one paid by a deposit from before, one in another currency, one made void.

## Sage Accounting

[Sage's pages for developers][sage] do not open for a program. What follows comes from search results that quote them, from Sage's own [sample code][sage-sample], and from what others built with the API ([its description][sage-openapi], [a library][sage-library]). It is the least certain of the three.

| Question           | Answer                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval           | OAuth 2.0 at `www.sageone.com/oauth2/auth/central`, and tokens from `oauth.accounting.sage.com/token`. The app says who it is in the form, not in a header                                                                                                                                                                         |
| Permissions        | `readonly`                                                                                                                                                                                                                                                                                                                         |
| How long it lasts  | An access token 5 minutes. A refresh token 31 days, and it works once                                                                                                                                                                                                                                                              |
| Which company      | `GET /v3.1/businesses` lists every company of the person who approves, and the approval opens all of them, also those that are added later. The dialog says so. If there are several, ChurnGrid gives the approval back and asks for somebody who can open only one. So an accountant with many clients cannot connect one of them |
| Invoices           | `GET /v3.1/sales_invoices`, up to 200 to a page, oldest first. ChurnGrid names the fields it wants, and the company in the header `X-Business`. If fewer come than Sage counts, the copy stops and has to begin again                                                                                                              |
| Which of them      | All but drafts, void, declined, pro forma and deleted ones. An invoice that is partly paid or disputed is Unpaid                                                                                                                                                                                                                   |
| Paid when          | The latest day in `payments_allocations`, which has credit notes too, or `last_paid`                                                                                                                                                                                                                                               |
| A contact's number | `reference` in the list of contacts, and the name comes from there too. An invoice only knows what its contact was called when it was made. If fewer contacts come than Sage counts, the copy stops too                                                                                                                            |
| Limits             | 1,296,000 calls a day and 150 at once, for the app and so for the whole installation. 100,000 invoices take five hundred calls, one at a time, and the contacts a few more                                                                                                                                                         |
| Giving it back     | `POST oauth.accounting.sage.com/revoke`. An access token that is out goes on working until it ends, which is five minutes at most                                                                                                                                                                                                  |

Still to be tried with a test company:

1. Is the permission called `readonly`, and is a call that would write refused with it? What does Sage's page say to the person who approves?
2. Does the address for approving need a country, or does it ask for one?
3. Does `attributes` take a list of names, and do all of them come back? Does `payments_allocations` hold a date for each?
4. Is `sort=created_at:asc` accepted, and does the order stay the same from page to page?
5. Is an amount a number or a text, and is `last_paid` empty until something is paid?
6. Which statuses are there? ChurnGrid takes one that it does not know for an invoice that is not paid.
7. Approve twice for the same company, and take one back. Does the other go on working? If not, connecting again as somebody who can now open a second company would also stop the source that works, because ChurnGrid gives an approval back that it cannot use.
8. Take ChurnGrid out in Sage. Is the next renewal answered with `invalid_grant`? A refresh token works once, so if the answer to a renewal is lost on its way, somebody has to connect again. How often does that happen?
9. Compare 20 invoices with their pages in Sage: some paid late, one paid in two parts, one covered by a credit note, one in another currency, one made void.

[intuit]: https://static.developer.intuit.com/output_html/qbo/docs/develop/authentication-and-authorization/faq.html
[intuit-limits]: https://static.developer.intuit.com/output_html/qbo/docs/learn/limits-and-throttles.html
[intuit-oauth]: https://static.developer.intuit.com/output_html/qbo/docs/develop/authentication-and-authorization/oauth-2.0.html
[intuit-queries]: https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries.html
[intuit-scopes]: https://static.developer.intuit.com/output_html/qbo/docs/learn/scopes.html
[sage]: https://developer.sage.com/accounting/
[sage-library]: https://github.com/chrisjohnleah/sage-business-cloud-accounting-api-ts
[sage-openapi]: https://github.com/nook-io/python-sage
[sage-sample]: https://github.com/Sage/sbca_api_python_sample
[xero]: https://developer.xero.com/documentation/api/accounting/invoices
[xero-contacts]: https://developer.xero.com/documentation/api/accounting/contacts
[xero-limits]: https://developer.xero.com/faq/limits
[xero-openapi]: https://github.com/XeroAPI/Xero-OpenAPI
[xero-scopes]: https://developer.xero.com/faq/granular-scopes
