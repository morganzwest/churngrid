import { BOOKS, type CONNECTED, type ConnectProblem, isApproved, isBooks, type Refusal } from '@churngrid/contract';

/** Each way a connection can fail, in words for a person, and the part of the form it is about (FR-33). */
export const CONNECT: Record<ConnectProblem, Refusal & { field: string }> = {
  'name-not-found': {
    field: 'host',
    title: 'No server has this name',
    text: 'Check the host name for typing mistakes.',
  },
  'address-refused': {
    field: 'host',
    title: 'This address is not allowed',
    text: 'It leads into a private network. ChurnGrid refuses that, to protect the servers it runs on.',
  },
  'no-answer': {
    field: 'host',
    title: 'The database did not answer',
    text: 'Check the host and the port, and that its firewall lets ChurnGrid in.',
  },
  'not-encrypted': {
    field: 'host',
    title: 'The connection is not encrypted',
    text: 'ChurnGrid only connects over TLS. Turn it on in the database, then try again.',
  },
  'certificate-refused': {
    field: 'authority',
    title: 'The certificate of the database is not trusted',
    text: 'It is for another name, it has expired, or nobody ChurnGrid knows has signed it. If the database has a certificate authority of its own, add its certificate. A certificate that MySQL or SQL Server made for itself does not name its server, so the server needs one that does.',
  },
  'sign-in-refused': {
    field: 'password',
    title: 'The database refused the sign-in',
    text: 'Check the user name and the password. The account may also be locked, expired, only for other addresses, or use a way of signing in that ChurnGrid does not support. After five failures ChurnGrid waits 15 minutes, so that it cannot lock the account.',
  },
  'no-such-database': {
    field: 'database',
    title: 'This sign-in cannot open that database',
    text: 'The server answered, but there is no database with this name, or this sign-in may not use it.',
  },
  'too-many-connections': {
    field: 'host',
    title: 'The database has no room for another connection',
    text: 'Every connection it allows is in use. Try again in a few minutes.',
  },
  busy: {
    field: 'host',
    title: 'The database is busy',
    text: 'It is still starting, has too much to do, or something else holds on to one of its tables. Try again in a few minutes.',
  },
  'not-let-in': {
    field: 'host',
    title: 'The database refuses connections from ChurnGrid',
    text: 'Its server answered, but it does not accept connections from this address, or has blocked it after too many failures. Its administrator has to allow the address of ChurnGrid. In Azure that is under Networking.',
  },
  'sent-elsewhere': {
    field: 'host',
    title: 'The server sends ChurnGrid to another address',
    text: 'ChurnGrid only connects to the server that you enter. In Azure, set the connection policy of the server to Proxy.',
  },
  'nothing-readable': {
    field: 'user',
    title: 'This sign-in cannot read any table',
    text: 'Give it the right to read the tables that ChurnGrid should use, then try again.',
  },
  'hidden-rows': {
    field: 'user',
    title: 'Some rows are hidden from this sign-in',
    text: 'PostgreSQL has row-level security here, and no policy that is sure to show this sign-in every row. Ask whoever runs the database for a policy that does, with “using (true)”, or for BYPASSRLS on its role. Then sync again. Earlier copies may lack rows too. If the rows it sees are all that you want, say so here.',
  },
  'may-not-read': {
    field: 'user',
    title: 'This key may not read the bucket',
    text: 'Let it list the bucket and read its files, as shown below.',
  },
  'wrong-region': {
    field: 'region',
    title: 'The bucket is in another region',
    text: 'Enter the region that the service shows for this bucket.',
  },
  'too-many-files': {
    field: 'folder',
    title: 'There are too many files in this folder',
    text: 'ChurnGrid reads up to 10,000. Choose a folder with fewer.',
  },
  'open-to-anyone': {
    field: 'user',
    title: 'This role does not ask for an external ID',
    text: 'Anybody who knows its name could then have ChurnGrid read your files. Change what the role trusts to the policy shown below.',
  },
  'not-connected': {
    field: 'host',
    title: 'HubSpot is not connected',
    text: 'This workspace is no longer connected to the HubSpot account that is read here. An Owner or Admin can connect it again on the HubSpot page. Then try again. If you use another account now, add HubSpot as a new source.',
  },
  'web-page': {
    field: 'link',
    title: 'This link gives a web page, not a file',
    text: 'It leads to a page that shows the file, or to one that asks who you are. Use the link that downloads the file itself. To check it, open it in a private window: the download should start at once.',
  },
  'broken-off': {
    field: 'host',
    title: 'The connection broke off',
    text: 'The server stopped half way, or it holds another kind of database than the one you chose.',
  },
};

/** The same for files in a bucket, where another part of the form is to blame. */
const FILES: Partial<typeof CONNECT> = {
  'name-not-found': {
    field: 'region',
    title: 'No service has this name',
    text: 'Check the region and the address for typing mistakes.',
  },
  'no-answer': {
    field: 'host',
    title: 'The service did not answer',
    text: 'Check the address, and that its firewall lets ChurnGrid in.',
  },
  'certificate-refused': {
    field: 'authority',
    title: 'The certificate of the service is not trusted',
    text: 'It is for another name, it has expired, or nobody ChurnGrid knows has signed it. If the service has a certificate authority of its own, add its certificate.',
  },
  'sign-in-refused': {
    field: 'password',
    title: 'The service refused the key',
    text: 'Check the key ID, the secret and the region. After five failures ChurnGrid waits 15 minutes.',
  },
  'no-such-database': {
    field: 'database',
    title: 'There is no such bucket here',
    text: 'Check the name of the bucket.',
  },
  'nothing-readable': {
    field: 'folder',
    title: 'There is nothing to read in this folder',
    text: 'Check the name of the folder. ChurnGrid found no CSV, TSV, JSON, Parquet or XLSX file in it that it can open. Files may also be empty, damaged or in an archive, or there may be more than 1,000 in one folder.',
  },
  'too-many-connections': {
    field: 'host',
    title: 'The service is busy',
    text: 'It asked ChurnGrid to wait. Try again in a few minutes.',
  },
  'broken-off': {
    field: 'host',
    title: 'The connection broke off',
    text: 'The service stopped half way, a file changed while it was read, or this is not a service for files.',
  },
};
const ROLE: typeof FILES = {
  ...FILES,
  'sign-in-refused': {
    field: 'user',
    title: 'The role could not be borrowed',
    text: 'Check its name, and that it trusts ChurnGrid with the external ID, as shown below. A new role can take a minute to work.',
  },
  'may-not-read': {
    field: 'user',
    title: 'This role may not read the bucket',
    text: 'Let it list the bucket and read its files, as shown below. If the files are encrypted with a KMS key of your own, it also has to be allowed to use that key.',
  },
  // Its address follows from the region, and nobody entered one
  'name-not-found': {
    field: 'region',
    title: 'Amazon has no such region',
    text: 'Check it for typing mistakes.',
  },
  'no-answer': { field: 'region', title: 'Amazon did not answer', text: 'Try again in a few minutes.' },
  'certificate-refused': {
    field: 'region',
    title: 'The certificate of Amazon is not trusted',
    text: 'Something between ChurnGrid and Amazon may be answering in its place. Ask whoever runs ChurnGrid for you.',
  },
  'too-many-connections': {
    field: 'region',
    title: 'Amazon is busy',
    text: 'It asked ChurnGrid to wait. Try again in a few minutes.',
  },
  'broken-off': {
    field: 'region',
    title: 'The connection broke off',
    text: 'Amazon stopped half way, or a file changed while it was read. Try again in a few minutes.',
  },
};
const AWAY = {
  field: 'host',
  title: 'HubSpot cannot be reached',
  text: 'It did not answer, or stopped half way. Try again in a few minutes.',
};
const HUBSPOT: typeof FILES = {
  ...Object.fromEntries(['name-not-found', 'no-answer', 'broken-off'].map((problem) => [problem, AWAY])),
  'too-many-connections': {
    field: 'host',
    title: 'HubSpot asks ChurnGrid to wait',
    text: 'All the apps of an account share a limit on requests. Try again in a few minutes. If this happens often, choose a schedule that copies less often.',
  },
  busy: {
    field: 'host',
    title: 'HubSpot has a problem at the moment',
    text: 'ChurnGrid could not read from it. Try again in a few minutes.',
  },
  'certificate-refused': {
    field: 'host',
    title: 'The certificate of HubSpot is not trusted',
    text: 'Something between ChurnGrid and HubSpot may be answering in its place. Ask whoever runs ChurnGrid for you.',
  },
  'may-not-read': {
    field: 'host',
    title: 'HubSpot does not let ChurnGrid read this',
    text: 'Its permissions there have changed. An Owner or Admin can disconnect HubSpot on the HubSpot page, and connect it again.',
  },
  'nothing-readable': {
    field: 'host',
    title: 'HubSpot does not let ChurnGrid read any records',
    text: 'Its permissions there have changed. An Owner or Admin can disconnect HubSpot on the HubSpot page, and connect it again.',
  },
};
/** And in an accounting system, where there is no form at all. */
const books = (name: string): Partial<Record<ConnectProblem, Refusal>> => ({
  'sign-in-refused': {
    title: `${name} does not let ChurnGrid in`,
    text: 'The approval was taken back or has run out, or whoever gave it may not see sales invoices there. Connect it again, as somebody who can see them.',
  },
  'no-answer': { title: `${name} did not answer`, text: 'Try again in a few minutes.' },
  'too-many-connections': {
    title: `${name} is not taking any more requests for now`,
    text: 'It limits how often ChurnGrid may ask. Try again in an hour. If it still says this, wait until tomorrow.',
  },
  'nothing-readable': {
    title: `There are no sales invoices in ${name} yet`,
    text: 'Drafts do not count, nor do invoices that were deleted or made void. Try again once there is one that you sent.',
  },
  'may-not-read': {
    title: `${name} gave an answer that ChurnGrid does not understand`,
    text: `Tell whoever runs ChurnGrid for you. What they set up at ${name} may be wrong, or ${name} has changed something.`,
  },
  'too-many-files': {
    title: 'There are too many invoices',
    text: `ChurnGrid reads up to 500,000. Export the ones you need from ${name}, and add them as a file instead.`,
  },
  'broken-off': {
    title: 'The invoices could not be read to the end',
    text: `They may have changed in ${name} meanwhile. ChurnGrid stopped, so that none is missed. Try again now.`,
  },
});
/** For a sheet at Google, where there is no form either. */
const SHEET: Partial<Record<ConnectProblem, Refusal>> = {
  'sign-in-refused': {
    title: 'Google does not let ChurnGrid read this sheet',
    text: 'The approval was taken back or has run out, or the sheet was deleted or is no longer shared with whoever approved it. If it was deleted, take it out of the bin in Google Drive first. If it is no longer shared, ask its owner to share it again. Then connect it again, and choose the same sheet. If that does not help, its owner may not let others download it.',
  },
  'no-answer': { title: 'Google did not answer', text: 'Try again in a few minutes.' },
  'too-many-connections': { title: 'Google asks ChurnGrid to wait', text: 'Try again in a few minutes.' },
  'may-not-read': {
    title: 'Google gave an answer that ChurnGrid does not understand',
    text: 'Tell whoever runs ChurnGrid for you. What they set up at Google may be wrong, or Google has changed something.',
  },
  'too-many-files': {
    title: 'This sheet is too large',
    text: 'Google gives out sheets of up to 10 MB. Put the tables that ChurnGrid needs in a sheet of their own, or download the sheet and add it as a file.',
  },
  'broken-off': {
    title: 'The sheet could not be read to the end',
    text: 'Nothing is wrong with your approval. Try again in a few minutes.',
  },
};
/** And for a link, where there is nothing to fill in but the link itself. */
const LINK: Partial<Record<ConnectProblem, Refusal>> = {
  'name-not-found': {
    title: 'No server has this name',
    text: 'The server may have gone, or the link has a typing mistake. Ask whoever gave you the link for a new one.',
  },
  'address-refused': {
    title: 'This address is not allowed',
    text: 'The link leads into a private network. ChurnGrid refuses that, to protect the servers it runs on. Use a link that works outside your office, or upload the file instead.',
  },
  'no-answer': {
    title: 'The server did not answer',
    text: 'Try again in a few minutes. If it goes on like this, ask whoever gave you the link.',
  },
  'certificate-refused': {
    title: 'The certificate of the server is not trusted',
    text: 'It is for another name, it has expired, or nobody ChurnGrid knows has signed it. Ask whoever runs that server to put it right, or upload the file instead.',
  },
  'sign-in-refused': {
    title: 'The server does not give this file to ChurnGrid',
    text: 'It may ask who you are, and ChurnGrid has only the link. Use a link that opens for anybody who has it.',
  },
  'no-such-database': {
    title: 'There is no file at this link',
    text: 'It may have been moved or withdrawn, or the link has a typing mistake. Ask whoever gave you the link for a new one.',
  },
  'too-many-connections': { title: 'The server asks ChurnGrid to wait', text: 'Try again in a few minutes.' },
  busy: { title: 'The server has a problem at the moment', text: 'Try again in a few minutes.' },
  'sent-elsewhere': {
    title: 'This link leads on to an address that ChurnGrid does not follow',
    text: 'It leads on more than five times, or to an address that does not start with https. Use the link of the file itself.',
  },
  'too-many-files': {
    title: 'This file is too large',
    text: 'ChurnGrid fetches up to 200 MB from a link. Upload the file instead, or put it in a bucket.',
  },
  'broken-off': {
    title: 'The connection broke off',
    text: 'The server stopped half way, or it does not say where the file ends. Try again in a few minutes. If it goes on like this, upload the file instead.',
  },
};
/** What to say about a failure, and beside which part of the form. */
export function problemOf(
  failed: ConnectProblem,
  c: { kind: (typeof CONNECTED)[number]; username: string } | undefined,
): { field: string; refusal: Refusal } {
  if (c && isBooks(c.kind)) return { field: '', refusal: books(BOOKS[c.kind])[failed] ?? CONNECT['broken-off'] };
  if (c?.kind === 'sheets' || c?.kind === 'link') {
    const { field: _, ...usual } = CONNECT[failed];
    const [field, words] = c.kind === 'link' ? ['link', LINK] : ['', SHEET];
    return { field, refusal: words[failed] ?? usual };
  }
  const own = c?.kind === 'hubspot' ? HUBSPOT : c?.kind === 's3' ? (isRole(c.username) ? ROLE : FILES) : {};
  const { field, ...refusal } = own[failed] ?? CONNECT[failed];
  return { field, refusal };
}
/** The same failure, with the table it is about. Its ID too, because two long names can begin the same. */
export const hiddenIn = ({ id, label }: { id: string; label: string }): Refusal & { table: string } => ({
  title: `Some rows of “${label.slice(0, 60)}” are hidden from this sign-in`,
  text: CONNECT['hidden-rows'].text,
  table: id,
});
/** Trying a link once more does not help with these. */
const ANOTHER: ConnectProblem[] = [
  ...(['sign-in-refused', 'no-such-database', 'web-page'] as const),
  ...(['sent-elsewhere', 'address-refused', 'name-not-found'] as const),
];
/** Whether a source stays as it is until somebody approves it again, or pastes another link. */
export const needsSomebody = (kind: string, problem: Refusal | null) =>
  problem !== null &&
  (isApproved(kind)
    ? problem.title === problemOf('sign-in-refused', { kind, username: '' }).refusal.title
    : kind === 'link' && ANOTHER.some((failed) => problem.title === (LINK[failed] ?? CONNECT[failed]).title));
export const isRole = (user: string) => user.startsWith('arn:');
