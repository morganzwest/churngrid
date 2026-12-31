# What Google does with a sheet, and what still has to be tried

Written on 28 December 2026 from Google's public documentation. **Nothing here has been tried with a real account.** ChurnGrid's part was built against a stand-in server of our own (`packages/testing/src/google.ts`) that behaves as described below, and every sheet in it is made up. The last section lists what a person with a Google account still has to try.

## What ChurnGrid does

- Whoever runs an installation makes an app of their own at Google, and puts its ID and secret in `CHURNGRID_BOOKS_APPS` (see [Setting it up](#setting-it-up)). Without one, the dialog says that nobody can connect a sheet here, and that a link or a file will do.
- An Owner, Admin or Analyst presses "Connect with Google Sheets", signs in at Google, and chooses one sheet there. If they choose none or several, ChurnGrid asks them to choose one.
- Every copy fetches the whole sheet as a workbook, in one call, so all tabs are of the same moment and dates are really dates. The reader then opens it like a file that somebody uploads. Hidden tabs and tabs without a table are left out, and the dialog says which.
- The workbook is kept encrypted while it is read, and deleted right after.
- A sheet can be copied every hour. That is two calls each time.
- A tab that was renamed or hidden stops the copy, and the source says which one it was. With its old name back, the next copy works.
- Every copy looks first whether the sheet is in the bin, because Google may go on giving it out. Once a day ChurnGrid also looks whether it can still read the sheet. If it was deleted, is no longer shared, or the approval was taken back, the source says so and is not copied by itself any more.
- Removing the source deletes the tokens. It ends the approval at Google too, unless another source of the installation lives by the same Google account. The same happens to the approval before when somebody else connects the sheet again.
- The ID of the sheet is kept beside the sealed tokens, and is not sealed itself. For a sheet that is open to anybody with the link, whoever knows the ID can open it. ChurnGrid never shows it.
- Only reading calls leave for Google Drive and Google Sheets. The one way out (`packages/egress/src/client.ts`) refuses any other before it is sent, except the ones that ask for tokens or end them.

## Setting it up

In the [Google Cloud console](https://console.cloud.google.com):

1. Make a project, and turn on the Google Drive API and the Google Picker API in it.
2. Under "Google Auth Platform", fill in what people see when they approve, and add the permission `https://www.googleapis.com/auth/drive.file`. Google calls it non-sensitive, so it does not have to review the app for it.
3. Publish the app. While it is in "Testing", an approval ends after 7 days.
4. Make a client of the type "Web application". The address to come back to is that of the installation followed by `/books/connected`.
5. Add its ID and secret to `CHURNGRID_BOOKS_APPS`, beside those of [accounting systems](ACCOUNTING.md) if there are any. The API and the worker need it.

```json
{ "sheets": { "id": "….apps.googleusercontent.com", "secret": "…" } }
```

## What Google does

| Question          | Answer                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Approval          | OAuth 2.0 at `accounts.google.com/o/oauth2/v2/auth`, and tokens from `oauth2.googleapis.com/token` ([OAuth 2.0][oauth])                                                                                                                                                        |
| Permission        | `drive.file`, for files that the person chooses and no others ([permissions][scopes]). It allows changes too. Google has none that only reads chosen files, and the one that only reads opens everything in Drive. The dialog says so                                          |
| Which sheet       | `trigger_onepick=true` shows Google's own file picker inside the sign-in, and `picked_file_ids` comes back with the code ([picker][picker]). ChurnGrid then asks what the file is, and takes only a Google sheet that is not in the bin                                        |
| How long it lasts | An access token about an hour. A refresh token until nobody has used it for six months, somebody takes it back, or the same account has more than 100 for the app. Google gives no new one when it is used, so ChurnGrid keeps the first                                       |
| The sheet         | `GET /drive/v3/files/{id}/export` as XLSX ([export][export]), up to 10 MB. A larger one is refused by Google, and ChurnGrid says what to do instead                                                                                                                            |
| Whether it stands | `GET /drive/v3/files/{id}` with its name, its type and whether it is in the bin. `supportsAllDrives=true` is needed for a sheet in a shared drive                                                                                                                              |
| Limits            | Quotas are per minute, and an export uses a small part of one ([limits][limits]). Google says "too many" with 403 as well as with 429. ChurnGrid tells the two kinds of 403 apart by the reason in the answer, and waits a minute. For a limit of a whole day it does not wait |
| Giving it back    | `POST oauth2.googleapis.com/revoke`. That ends everything the person has approved for the app, not only one sheet. So ChurnGrid keeps the ID of the account (`permissionId`) beside each connection, and ends an approval only with the last of them                           |

## Still to be tried with a real account

1. Does the file picker inside the sign-in work for a client of the type "Web application"? Google describes it for apps on a computer or a phone. **If it does not, nobody can choose a sheet this way,** and the picker has to be a page of its own that loads Google's script, which the content policy of the console does not allow today.
2. Does `state` come back beside `picked_file_ids`? Without it ChurnGrid cannot tell whose approval it is, and refuses it.
3. Does the picker offer only sheets, with `mimetypes`, and can several be chosen although ChurnGrid does not ask for that?
4. Approve a second sheet with the same account. Does the first source go on working?
5. Remove one of the two sources, and then the other. Does "Third-party apps" in the Google account show ChurnGrid until the second is gone, and not after?
6. Put the sheet in the bin. Then take it back out, and stop sharing it with the person who approved. Does ChurnGrid notice both within a day?
7. What does Google answer for a sheet above 10 MB? ChurnGrid expects 403 with the reason `exportSizeLimitExceeded`. And does one just below that arrive within two minutes, which is how long ChurnGrid waits?
8. Copy a sheet with dates, percentages, amounts in pounds, formulas, merged cells, a filter and a hidden tab, and compare 20 rows.
9. Connect a sheet that is in a shared drive, and copy it. Then one whose owner does not let others download it. What does Google answer? ChurnGrid takes it for an approval that has ended, and says that this may be the reason.
10. Does an account that belongs to a company let its people approve ChurnGrid? Its administrator can forbid that, and then what does the person see?

# Links to a file

A link needs no app and no account. ChurnGrid fetches it like a browser that is not signed in, up to 200 MB and for ten minutes at most, and says nothing about who is asking. A server that sends less than about 20 KB in a second is not waited for.

- Whoever has the link can read the file, so the link is sealed like a password. It is never shown again, and never written to a log, the audit trail or a job. Only the name of its server is.
- Shared files are often behind another address, so up to five redirects are followed. Each has to be `https`, and each goes past the outbound guard like the first. Nothing that a server sent, such as a cookie, is taken along to the next.
- An answer has to say how long it is, or where it ends. Otherwise a file that broke off half way would look like all of it.
- A web page, such as one to sign in on, is refused as that. What is in the answer decides, because some servers call a real file a page.
- A Google sheet can be [published as a CSV][publish], which gives such a link. Anybody who gets hold of it can read the tab. The form says so, and connecting the sheet is safer.

Still to be tried: a sheet that was published at Google, and a file shared from Dropbox, OneDrive and SharePoint, each with a link that gives the file itself.

[export]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export
[limits]: https://developers.google.com/workspace/drive/api/guides/limits
[oauth]: https://developers.google.com/identity/protocols/oauth2/web-server
[picker]: https://developers.google.com/workspace/drive/picker/guides/overview-desktop
[publish]: https://support.google.com/docs/answer/183965
[scopes]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
