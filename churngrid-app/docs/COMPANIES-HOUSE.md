# What Companies House does, and what still has to be tried

Written on 28 December 2026 from the public documentation of Companies House. **Nothing here has been tried with a real key.** ChurnGrid's part was built against a stand-in server of our own (`packages/testing/src/companies-house.ts`) that behaves as described below, and every company in it is made up. The last section lists what a person with a key still has to try.

## What ChurnGrid does

- Nothing is asked until an Owner or Admin connects Companies House under Connections with a key of the organisation's own, and a recipe has "Company age and overdue accounts" switched on. The key is tried first and then kept sealed.
- Only company numbers are sent, one at a time, through the outbound guard, to one address. A value that does not look like a company number is never sent, such as one with anything between its digits: 1985-03-12 or 12-34-56. Eight digits that mean something else look the same, so the step says which column it takes them from before it is switched on.
- The worker asks, and not the reader as section 13.5 of the plan has it. A company number is not a customer's file, and the worker already sends webhooks through the guard.
- One job asks for a minute at most, and rests so that no five minutes hold more than 500 questions. Two jobs never ask at once.
- An answer is kept for 30 days at most and asked again after 27, or on the day after the next accounts are due. Disconnecting deletes the key and every answer at once.
- Facts are dated. For every past day ChurnGrid works out from the filing history whether accounts were overdue then (`packages/enrich/src/judge.ts`). Days that the history cannot speak for are unknown.
- Company numbers come from every copy that facts are worked out from. A client that has left may only be in an older copy, and "unknown" for those alone would tell the model who left. On a past day a record has the number that it had then, because a firm may blank it when a client leaves.
- A dataset keeps the facts it was trained on. Once the answers are 30 days old they are gone, so such a dataset cannot be worked out again from its copies, map and recipe alone (FR-63).

## What the documentation says

| Question             | Answer                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Address              | `https://api.company-information.service.gov.uk`, with [`/company/{number}`][profile] and [`/company/{number}/filing-history`][history]                                                |
| Signing in           | HTTP Basic, with the key as the user name and no password ([authentication][auth])                                                                                                     |
| How many questions   | 600 in five minutes for each key, then status 429 until the five minutes are over ([limits][limits]). ChurnGrid stops at 500                                                           |
| Company age          | `date_of_creation` and `date_of_cessation` in the profile                                                                                                                              |
| Accounts of today    | `accounts.next_accounts.due_on` and `.overdue` in the profile                                                                                                                          |
| Accounts of the past | The filing history with `category=accounts`. The day a line was filed is `date`, and the period is in `description_values.made_up_date`. The names of the lines are [published][names] |

When accounts are due is not in the filing history. ChurnGrid works it out by sections 442 and 443 of the Companies Act 2006: nine months after the end of the period, or six for a public company, and 21 or 18 months after the company began if its first period was longer than a year. A notice that shortened a period moves the day.

## What this cannot know

- Companies House can grant more time for one set of accounts, and does not publish that it did. Such accounts count as late although nobody was at fault.
- Charities, societies and some others file elsewhere. Their accounts are unknown, not "on time".

## Still to be tried with a real key

1. Connect with a new REST key for the live environment, and with a key that was deleted. Is the second answered with 401?
2. Compare ten companies with their pages on the public site: one that was late once, one that is late now, one that changed its year end, one in its first year, one that is dissolved, a public one, an LLP, one in Scotland (`SC`), one in Northern Ireland (`NI`) and a charity.
3. Is `items_per_page=100` accepted for the filing history, and does `total_count` count only lines of the category that was asked for?
4. Do lines of kind `change-account-reference-date` hold the new day in `description_values.new_date`?
5. Does the profile of a company that was struck off still have `next_accounts`? ChurnGrid takes the accounts that were never filed as late until the company closed, and works the day out if it is not there.
6. Ask 700 questions in five minutes. When does 429 come, and for how long?

[auth]: https://developer-specs.company-information.service.gov.uk/guides/authorisation
[history]: https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference/filing-history/list
[limits]: https://developer-specs.company-information.service.gov.uk/guides/rateLimiting
[names]: https://github.com/companieshouse/api-enumerations/blob/master/filing_history_descriptions.yml
[profile]: https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference/company-profile/company-profile
