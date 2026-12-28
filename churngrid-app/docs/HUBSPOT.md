# What HubSpot does, and what still has to be tried

Written on 28 December 2026 from HubSpot's public documentation, for API version `2026-09` and developer platform `2026.09`. **Nothing here has been tried in a real HubSpot account.** ChurnGrid's part is being built against a stand-in server of our own that behaves as described below. The last section lists what a person with a developer test account still has to try.

## The questions in the plan

| Question                                                    | What the documentation says                                                                                                                                                                                                                                                                           | The design                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| How long does HubSpot wait for a workflow action to answer? | It does not say. An answer of 5xx is sent again, with growing waits, for up to three days. 4xx counts as failed, except 429 ([reference][action])                                                                                                                                                     | Answer within 2 seconds, or say that the action is waiting (`BLOCK`, one hour) and finish it by callback   |
| Which permission does the callback need?                    | One page names `automation`, which is called legacy. The API's own description names ten, and says that any one is enough, `workflows.read` among them ([callback][callback]). The [list of permissions][scopes] has a row for the first only, and recommends newer ones such as `workflows.all.read` | Ask for `automation`. Every wait ends after an hour, so a refused callback cannot hold a workflow for ever |
| How long does a refresh token last?                         | "They stay valid indefinitely unless the user uninstalls your app or you revoke them manually", but renewing may give a new one ([article][refresh]). An access token lasts 30 minutes ([tokens][tokens])                                                                                             | Keep whichever refresh token came last                                                                     |
| Which signature does an action carry?                       | "Requests made for your custom action will use the v2 version of the X-HubSpot-Signature" ([guide][guide])                                                                                                                                                                                            | Check version 3 when it is there, and version 2 otherwise                                                  |

## What differs from what the plan expected

- **Version 2 of the signature holds no time.** It is a plain SHA-256 of the app's secret, the method, the address and the body ([validation][validation]), so the age of a request cannot be checked. A copied request is stopped by its callback ID instead: for four days it gets the answer that was given before, and after that it is refused. It is never scored again. A request for the choices of a field has no callback ID, so a copy of one can show the names of the questions.
- **Addresses have a date, not a number.** `/crm/v3/…` and the like stop being supported in September 2027 ([announcement][legacy]). A dated version is supported for 18 months ([versions][versions]), so `2026-09` has to be replaced before March 2028.
- **An app has one definition of its action, for every account.** It cannot name only the record types that one customer has set up. It names all four, and a type without a question lets the workflow carry on.
- **A request names only the HubSpot account.** ChurnGrid finds the workspace by it, so an account can be connected to one workspace at a time.

## Facts to build on

**Connecting** ([OAuth][oauth], [tokens][tokens])

- The person approves at `https://app.hubspot.com/oauth/authorize` with `client_id`, `redirect_uri`, `scope`, `optional_scope` and `state`.
- `POST https://api.hubapi.com/oauth/2026-09/token` gives and renews tokens, as a form. The answer has `access_token`, `refresh_token`, `expires_in`, `hub_id` and `scopes`. A code works once and for a short time.
- A refresh token that no longer works gives `invalid_grant`.
- `GET /account-info/2026-09/details` gives the account's name ([account][account]).
- `DELETE /appinstalls/2026-09/external-install` removes the app from the account and emails its administrators ([uninstall][uninstall]).

**Reading** ([records][records], [list][list], [search][search], [associations][associations])

- `0-1` is contacts, `0-2` companies, `0-3` deals and `0-5` tickets ([types][types]).
- `GET /crm/objects/2026-09/{type}` lists every record, 10 on a page unless `limit` says more, with `paging.next.after`.
- `POST …/batch/read` takes 100 IDs. It may answer 207, with errors beside the results ([batch][batch]).
- `POST …/search` gives 200 on a page and a `total`, but no more than 10,000 for one search, and what is sent has at most 3,000 characters. A new record appears after a few moments. Archived ones never do.
- The last change is `lastmodifieddate` for contacts and `hs_lastmodifieddate` for the others.
- Several choices in one property are parted by `;` ([properties][properties]).
- `POST /crm/associations/2026-09/{from}/{to}/batch/read` takes 1,000 IDs. The main company of a contact or deal has the label `Primary`.
- A deleted record can be restored for 90 days. The ID of a merged one gives the record that is left.

**Limits** ([usage][usage])

- 110 calls in 10 seconds for each account with an OAuth app from the marketplace, 100 or more for others. 5 searches a second, shared with every other app of that account.
- Too many gives 429 with `errorType: RATE_LIMIT`. `X-HubSpot-RateLimit-Remaining` says what is left, but not for searches.
- When we answer an action with 429, HubSpot reads our `Retry-After` in milliseconds, not seconds ([errors][errors]).

**The workflow action** ([reference][action], [definition][definition])

- HubSpot sends `callbackId`, `origin.portalId`, `object.objectId`, `object.objectType` and `inputFields`.
- The answer is `outputFields`, with `hs_execution_state` as `SUCCESS`, `FAIL_CONTINUE` or `BLOCK`. A blocked one has `hs_expiration_duration`, such as `PT1H`. Without it the wait is a week.
- `POST /automation/actions/callbacks/2026-09/{callbackId}/complete` finishes a blocked one, and answers 204. The example sends `outputFields` only. The API's own description also asks for `typedOutputs`.
- The choices of a field can come from an address of ours. HubSpot sends the record type and what somebody typed, and expects `options`, `after` and `searchable`.
- Every answer needs a label in `outputFieldLabels`.

## Still to be tried in a real account

You need a developer test account with made-up records, and a public https address with a small test server behind it that can write down a request, wait before it answers, and leave out the callback. Use a test app with a secret that is thrown away afterwards. Both addresses of the action have to lead to the test server, and so does the return address of the app, where the code for the first tokens arrives. Points 7 to 13 are calls made by hand with those tokens. Write the date and what happened beside each point.

1. Upload the project in `hubspot-app/` with `hs project upload`. Does HubSpot accept it as it is? Does the action appear in a workflow?
2. Write down the headers of one action, and of one request for the choices of a field. Which signatures are there: version 2, 3 or both? Keep one of each for our tests.
3. Answer an action after 2, 5, 10, 20 and 30 seconds. From when on does the history of the workflow show a failure or a second try? Does the second try have the same `callbackId`?
4. Answer `BLOCK` with `PT1H` and never call back. Does the workflow carry on after an hour?
5. Answer `BLOCK` and call back a minute later, with `outputFields` only. Does it work when the app has `automation`, and when it has only `workflows.read` or `workflows.all.read`?
6. Add a branch on `churngrid_risk` after the action. Can it be chosen? Does it need the choices listed in the definition?
7. Renew the tokens twice. Is the refresh token a new one, and does the old one still work? Then approve the same account a second time, and renew with the token from before.
8. Read in one batch an ID that does not exist, one that was deleted and one that was merged. What comes back for each?
9. Send more than 5 searches within a second. Does the 429 have `Retry-After`?
10. In an account with more than 10,000 contacts, is the `total` of a search the same as the number of records in the list? ChurnGrid notices removed records by it.
11. Search with a filter on `hs_object_id` greater than some ID, sorted by `hs_object_id`. Does it give the records in the order of their numbers? ChurnGrid gets past the 10,000 of one search that way.
12. Renew the tokens while the old access token is in use. Does the old one still work until it ends?
13. Make a property for tickets with `crm.objects.tickets.write` alone. The description of that call names `crm.schemas.tickets.write`, which the list of permissions does not have.
14. Last of all, remove the app in HubSpot. Then read a company with an access token that is still valid, and renew the tokens. What do both answer?

[account]: https://developers.hubspot.com/docs/api-reference/latest/account/account-information/get-account-details.md
[action]: https://developers.hubspot.com/docs/api-reference/latest/automation/workflow-actions/custom-action-reference.md
[associations]: https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide.md
[batch]: https://developers.hubspot.com/docs/api-reference/latest/crm/objects/companies/batch/get-companies.md
[callback]: https://developers.hubspot.com/docs/api-reference/latest/automation/workflow-actions/callbacks/complete-callback
[definition]: https://developers.hubspot.com/docs/apps/developer-platform/add-features/custom-workflow-actions.md
[errors]: https://developers.hubspot.com/docs/api-reference/latest/error-handling.md
[guide]: https://developers.hubspot.com/docs/api-reference/latest/automation/workflow-actions/custom-action-guide.md
[legacy]: https://developers.hubspot.com/changelog/legacy-apis-and-legacy-apps-whats-going-unsupported-and-when
[list]: https://developers.hubspot.com/docs/api-reference/latest/crm/objects/companies/get-companies.md
[oauth]: https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth/working-with-oauth.md
[properties]: https://developers.hubspot.com/docs/api-reference/latest/crm/properties/guide.md
[records]: https://developers.hubspot.com/docs/api-reference/latest/crm/using-object-apis.md
[refresh]: https://developers.hubspot.com/blog/oauth-token-management-hubspot-integrations
[scopes]: https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes.md
[search]: https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm.md
[tokens]: https://developers.hubspot.com/docs/api-reference/latest/authentication/manage-oauth-tokens.md
[types]: https://developers.hubspot.com/docs/api-reference/latest/crm/understanding-the-crm.md
[uninstall]: https://developers.hubspot.com/docs/api-reference/latest/app-management/app-uninstalls/uninstall-app.md
[usage]: https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines.md
[validation]: https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/request-validation.md
[versions]: https://developers.hubspot.com/docs/developer-tooling/platform/versioning.md
