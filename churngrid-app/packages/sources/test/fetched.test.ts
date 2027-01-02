/** Google Sheets and links, which give a whole file each time. Both against stand-ins, through a real guard and reader. */
import { randomInt } from 'node:crypto';
import { APPROVED_AT } from '@churngrid/books';
import { eq, schema } from '@churngrid/db';
import { Outside } from '@churngrid/egress';
import { madeUpSheet, startGoogle, startLinks, startTogether } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Approvals } from '../src/index.ts';
import { answer, everything, fault, settled, somebody, trail, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

let their: Awaited<ReturnType<typeof startTheirs>>;
let google: Awaited<ReturnType<typeof startGoogle>>;
let server: Awaited<ReturnType<typeof startLinks>>;
let approvals: Approvals;
let who: Workspace;
beforeAll(async () => {
  [their, google, server] = await startTogether([startTheirs(() => who, []), startGoogle(), startLinks()]);
  const { parts, guard } = their.s;
  for (const service of [...google.services, server]) guard.serve(service);
  // Leads into a private network
  guard.names['inside.harbour.example'] = ['10.0.0.5'];
  const outside = new Outside({ guard: guard.address, tokens: parts.tokens, ca: `${google.ca}\n${server.ca}` });
  const { db, vault } = parts;
  approvals = new Approvals({ db, vault, outside, address: 'http://localhost', apps: { sheets: google.app } });
  Object.assign(parts, { approvals, outside });
});
afterAll(async () => {
  await their?.stop();
  await Promise.all([google?.stop(), server?.stop()]);
});
beforeEach(async () => {
  google.withdraw();
  Object.assign(google, { fault: undefined, allows: Number.POSITIVE_INFINITY, most: 10 * 1024 * 1024 });
  google.chosen = [madeUpSheet()];
  // Google knows one approval for each person, so nobody is in two tests
  google.person = String(randomInt(10 ** 12, 10 ** 13));
  google.asked.length = server.asked.length = 0;
  server.files.clear();
  who = await somebody(their.s.t.db);
});

const looked = async (id: string) => {
  const state = () => their.s.connections.state(who, id);
  await expect.poll(async () => (await state()).status, { timeout: 60_000 }).not.toBe('testing');
  return state();
};
const add = async (state: Awaited<ReturnType<typeof looked>>, name = 'Client list') => {
  const { id } = await their.s.sources.add(who, { connection: state.id, name, tables: everything(state) });
  return settled(their.s, who, id);
};
const sealed = () =>
  their.s.t.asAdmin((sql) => sql`select id from churngrid.sealed_values where org_id = ${who.orgId}`);
/** What was fetched is only there while it is read. */
const leftBehind = (connection: string) =>
  their.s.store.readAll(who, { kind: 'fetched', connection }).then(
    () => true,
    () => false,
  );

describe('Google Sheets', () => {
  const finish = async () => {
    const { address } = await approvals.begin(who, 'sheets');
    return approvals.finish(who, {
      ...google.approve(),
      state: new URL(address).searchParams.get('state') ?? '',
    });
  };
  const connect = async () => looked((await finish()).id);
  const ends = () => google.asked.filter((a) => a.includes('/revoke')).length;
  const exports = () => google.asked.filter((a) => a.includes('/export')).length;
  const nextDay = async () => {
    await their.s.t.asAdmin((sql) => sql`update churngrid.connections set check_at = now() where check_at is not null`);
    await approvals.checkDue(new AbortController().signal);
  };

  it('are approved at Google, looked at, and copied tab by tab out of one file', async () => {
    const [sheet] = google.chosen;
    const state = await connect();
    expect(state).toMatchObject({ kind: 'sheets', name: sheet?.name, status: 'ready', problem: null });
    expect(state.found?.tables.map((t) => [t.name, t.rows])).toEqual([
      ['Clients', 40],
      ['Tickets', 120],
    ]);
    expect(state.found?.tables[0]?.columns.map((c) => [c.name, c.type])).toEqual([
      ['Client ID', 'id'],
      ['Client', 'text'],
      ['Signed on', 'date'],
      ['Monthly fee', 'number'],
      ['Status', 'yes_no'],
    ]);
    expect(await leftBehind(state.id)).toBe(false);
    google.asked.length = 0;
    const page = await add(state);
    expect(page).toMatchObject({ kind: 'sheets', detail: sheet?.name, status: 'ok', rows: 160, every: 'day' });
    // Both tables are of the same moment
    expect(exports()).toBe(1);
    expect(await leftBehind(state.id)).toBe(false);
    const said = await trail(their.s, who);
    expect(said).toEqual(
      expect.arrayContaining(['ChurnGrid approved in Google Sheets, to read one sheet', 'Copy v1 made, 160 rows']),
    );
    expect(said.join()).not.toContain('Harbour client list');
    expect(google.written).toEqual([]);
  });

  it('are copied again as often as every hour, and stop when a column has another name', async () => {
    const { id } = await add(await connect());
    await their.s.sources.schedule(who, { id, every: 'hour' });
    expect(await their.sync(id)).toMatchObject({ status: 'ok', same: true, every: 'hour' });
    const rows = google.chosen[0]?.tabs[0]?.rows as (string | number)[][];
    (rows[1] as unknown[])[3] = 999;
    expect(await their.sync(id)).toMatchObject({ status: 'ok', same: false, copy: 2 });
    (rows[0] as unknown[])[3] = 'Fee each month';
    const changed = await their.sync(id);
    expect(changed).toMatchObject({ status: 'changed', copy: 2 });
    expect(changed.change?.tables[0]?.missing).toMatchObject([
      { name: 'Monthly fee', match: { name: 'Fee each month' } },
    ]);
    await their.s.sources.settle(who, answer(changed));
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', rows: 160 });
  });

  it('notice within a day that the sheet is no longer theirs to read, and go on with the same sheet only', async () => {
    const [sheet] = google.chosen;
    const { id } = await add(await connect());
    google.fault = 500;
    await nextDay();
    google.fault = undefined;
    expect(await their.s.sources.one(who, id)).toMatchObject({ status: 'ok' });
    Object.assign(sheet ?? {}, { trashed: true });
    await nextDay();
    const ended = await their.s.sources.one(who, id);
    expect(ended).toMatchObject({ status: 'failed', dueAt: null, ended: true, copy: 1 });
    expect(ended.problem?.title).toBe('Google does not let ChurnGrid read this sheet');
    expect(await trail(their.s, who)).toContain('Google Sheets no longer lets ChurnGrid in');

    google.chosen = [madeUpSheet(3, 'Another sheet (made up)')];
    const other = await connect();
    expect(await fault(their.s.sources.reconnect(who, { id, connection: other.id }))).toMatch(
      /^This source is “Harbour client list \(made up\)” in Google Sheets, and you approved “Another sheet \(made up\)”. Connect the same sheet/,
    );
    google.chosen = [{ ...(sheet as NonNullable<typeof sheet>), trashed: false }];
    await their.s.sources.reconnect(who, { id, connection: (await connect()).id });
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', problem: null, ended: false });
    expect(await trail(their.s, who)).toContain('Google Sheets connected again');
  });

  it('end an approval at Google only with the last sheet of the same person', async () => {
    const one = await add(await connect(), 'One');
    google.chosen = [madeUpSheet(3, 'Another sheet (made up)')];
    const two = await add(await connect(), 'Two');
    // Somebody of the same account comes back without a sheet. Theirs go on all the same
    google.chosen = [];
    expect(await fault(finish())).toBe(
      'ChurnGrid needs one Google sheet, and you chose none or several. Connect it again, and choose one there. An Excel file in Drive has to be saved as a Google sheet first. ChurnGrid kept nothing of this approval, but it stays in your Google account until you remove ChurnGrid there, which ends it for every sheet.',
    );
    await their.s.sources.remove(who, one.id);
    expect(ends()).toBe(0);
    expect(await their.sync(two.id)).toMatchObject({ status: 'ok' });
    await their.s.sources.remove(who, two.id);
    expect(ends()).toBe(1);
    expect(await sealed()).toHaveLength(0);
  });

  it('are not copied any more once they are in the bin, although Google still gives them out', async () => {
    const { id } = await add(await connect());
    Object.assign(google.chosen[0] ?? {}, { trashed: true });
    expect(await their.sync(id)).toMatchObject({ status: 'failed', ended: true, dueAt: null, copy: 1 });
  });

  it('say which tab was renamed, and go on when it has its old name back', async () => {
    const { id } = await add(await connect());
    const [clients] = google.chosen[0]?.tabs ?? [];
    Object.assign(clients ?? {}, { name: 'Clients 2026' });
    const page = await their.sync(id);
    expect(page).toMatchObject({ status: 'failed', copy: 1 });
    expect(page.problem?.title).toBe('A tab that is copied is no longer there');
    expect(page.problem?.text).toContain('“Clients” was renamed, hidden or removed.');
    expect(page.dueAt).not.toBeNull();
    const other = await connect();
    expect(await fault(their.s.sources.reconnect(who, { id, connection: other.id }))).toMatch(
      /^This sheet has no tab called “Clients” that can be read/,
    );
    Object.assign(clients ?? {}, { name: 'Clients' });
    expect(await their.sync(id)).toMatchObject({ status: 'ok', problem: null });
  });

  it('end the approval of whoever had connected them before, when somebody else does it again', async () => {
    const { id } = await add(await connect());
    // The same person once more. Google knows one approval for each
    await their.s.sources.reconnect(who, { id, connection: (await connect()).id });
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok' });
    expect(ends()).toBe(0);
    google.person = String(randomInt(10 ** 12, 10 ** 13));
    await their.s.sources.reconnect(who, { id, connection: (await connect()).id });
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok' });
    expect(ends()).toBe(1);
  });

  it('say so when Google gives no file that large', async () => {
    const { id } = await add(await connect());
    google.most = 100;
    const page = await their.sync(id);
    expect(page).toMatchObject({ status: 'failed', ended: false, copy: 1 });
    expect(page.problem?.title).toBe('This sheet is too large');
    expect(page.dueAt).not.toBeNull();
  });

  it('keep one token that Google never replaces, however often it is used', async () => {
    google.lasts = 30;
    const { id } = await add(await connect());
    for (let i = 0; i < 2; i++) expect(await their.sync(id)).toMatchObject({ status: 'ok' });
    const [row] = await their.s.t.db.withTenant(who, (tx) =>
      tx.select().from(schema.connections).where(eq(schema.connections.status, 'used')),
    );
    if (!row) throw new Error('No source uses a connection');
    const still = () => APPROVED_AT.sheets.still(approvals.read(who, row, null), row.username);
    expect(await Promise.all([still(), still(), still()])).toEqual([true, true, true]);
    expect(await sealed()).toHaveLength(1);
    google.lasts = 1800;
  });
});

describe('a link', () => {
  const LINK = 'https://files.harbour.example/s/a-made-up-secret/clients.csv?key=another-made-up-secret';
  const PATH = '/s/a-made-up-secret/clients.csv';
  const csv = (fee = 100, separator = ',') =>
    Buffer.from(
      [
        'Client ID,Signed on,Monthly fee',
        ...Array.from({ length: 30 }, (_, i) => `C-${i + 1},${(i % 28) + 1}/02/2024,${fee + i}`),
      ]
        .join('\n')
        .replaceAll(',', separator),
    );
  const file = (body: Buffer) => ({ status: 200, body, headers: { 'content-type': 'text/csv' } });
  const open = async (link = LINK) => looked((await their.s.connections.link(who, { link })).id);
  const told = async (link = LINK) => {
    const { status, problem } = await open(link);
    expect(status).toBe('refused');
    expect(problem?.field).toBe('link');
    return problem?.refusal.title;
  };

  it('is followed to its file, copied like any source, and never shown again', async () => {
    server.files.set(PATH, { status: 302, headers: { location: '/really/here' } });
    server.files.set('/really/here', file(csv()));
    const state = await open();
    expect(state).toMatchObject({ kind: 'link', name: 'files.harbour.example', status: 'ready' });
    expect(state.found?.tables[0]?.columns.map((c) => [c.name, c.type])).toEqual([
      ['Client ID', 'id'],
      ['Signed on', 'date'],
      ['Monthly fee', 'number'],
    ]);
    const page = await add(state);
    expect(page).toMatchObject({ kind: 'link', detail: 'files.harbour.example', status: 'ok', rows: 30 });
    expect(page.tables[0]?.label).toBe('Client list');
    await their.s.sources.schedule(who, { id: page.id, every: 'hour' });
    expect(await their.sync(page.id)).toMatchObject({ status: 'ok', same: true });
    server.files.set('/really/here', file(csv(200)));
    expect(await their.sync(page.id)).toMatchObject({ status: 'ok', copy: 2 });
    expect(await leftBehind(state.id)).toBe(false);

    const everywhere = JSON.stringify([
      await their.s.sources.one(who, page.id),
      await their.s.connections.about(who, page.id),
      await trail(their.s, who),
      await their.s.t.asAdmin((sql) => sql`select * from churngrid.connections where org_id = ${who.orgId}`),
      await their.s.t.asAdmin((sql) => sql`select * from churngrid.jobs where org_id = ${who.orgId}`),
      their.s.log,
      their.s.guard.log,
    ]);
    expect(everywhere).toContain('files.harbour.example');
    expect(everywhere).not.toContain('made-up-secret');
    await their.s.sources.remove(who, page.id);
    expect(await sealed()).toHaveLength(0);
  });

  it('is checked before anybody is asked', async () => {
    const said = (link: string) => fault(their.s.connections.link(who, { link }));
    expect(await said(' ')).toBe('Paste the link.');
    expect(await said('http://files.harbour.example/a.csv')).toMatch(
      /^This link starts with http, which is not encrypted/,
    );
    for (const none of ['files.harbour.example/a.csv', 'ftp://files.harbour.example/a.csv', 'file:///etc/passwd'])
      expect(await said(none)).toMatch(/^This is not a whole link/);
    expect(await said('https://somebody:word@files.harbour.example/a.csv')).toMatch(/^Leave out the name/);
    expect(await said('https://files.harbour.example:5432/a.csv')).toMatch(/^ChurnGrid cannot use the number/);
    expect(await said(`https://${'a.'.repeat(130)}example/a.csv`)).toBe('This link is too long.');
    expect(await said('https://docs.google.com/spreadsheets/d/e/made-up/pubhtml')).toMatch(
      /^This link shows the sheet as a web page/,
    );
    for (const page of ['d/made-up/edit?usp=sharing#gid=0', 'u/1/d/made-up/view', 'd/made-up'])
      expect(await said(`https://docs.google.com/spreadsheets/${page}`)).toMatch(
        /^This is the page on which people edit/,
      );
    for (const out of ['d/e/made-up/pub?output=csv', 'd/made-up/export?format=csv'])
      expect(await said(`https://docs.google.com/spreadsheets/${out}`)).toBeUndefined();
    expect(server.asked).toEqual([]);
  });

  it('says what is wrong with it, in words about a link', async () => {
    expect(await told()).toBe('There is no file at this link');
    server.files.set(PATH, { status: 403 });
    expect(await told()).toBe('The server does not give this file to ChurnGrid');
    server.files.set(PATH, { status: 503 });
    expect(await told()).toBe('The server has a problem at the moment');
    const page = Buffer.from('\n<!DOCTYPE html><html><title>Sign in</title></html>');
    server.files.set(PATH, file(page));
    expect(await told()).toBe('This link gives a web page, not a file');
    server.files.set(PATH, { status: 302, headers: { location: 'https://inside.harbour.example/' } });
    expect(await told()).toBe('This address is not allowed');
    server.files.set(PATH, { status: 302, headers: { location: PATH } });
    expect(await told()).toBe('This link leads on to an address that ChurnGrid does not follow');
    expect(await told('https://nobody.harbour.example/a.csv')).toBe('No server has this name');
    // What the reader itself has to say about a file goes to whoever pasted the link
    server.files.set(PATH, file(Buffer.alloc(0)));
    expect(await told()).toMatch(/empty/i);
    expect(await sealed()).toHaveLength(8);
  });

  it('is read in the way that somebody corrected, in the preview and ever after', async () => {
    const above = Buffer.from('Exported,by,hand\nfor,the,board\n');
    server.files.set(PATH, file(Buffer.concat([above, csv()])));
    const first = await open();
    await their.s.connections.again(who, first.id, { heading_row: 3 });
    const state = await looked(first.id);
    expect(state).toMatchObject({ status: 'ready', choices: { heading_row: 3 } });
    expect(state.found?.tables[0]).toMatchObject({ heading_row: 3, rows: 30 });
    // One wrong number throws nothing away
    await their.s.connections.again(who, first.id, { heading_row: 500 });
    const kept = await looked(first.id);
    expect(kept).toMatchObject({ status: 'ready', choices: { heading_row: 3 }, found: state.found });
    expect(kept.problem?.refusal.title).toBeTruthy();
    const { id } = await add(state);
    expect(await their.sync(id)).toMatchObject({ status: 'ok', rows: 30, same: true });
    // Nobody else can, nor once a source uses it
    expect(await fault(their.s.connections.again(who, first.id, {}))).toBeDefined();

    // Another link to the same table, read in the same way
    server.files.set('/moved.csv', file(Buffer.concat([above, csv(300)])));
    server.files.delete(PATH);
    const lost = await their.sync(id);
    expect(lost).toMatchObject({ status: 'failed', ended: true, copy: 1 });
    const next = await open('https://files.harbour.example/moved.csv');
    await their.s.sources.reconnect(who, { id, connection: next.id });
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', ended: false, copy: 2, rows: 30 });
    expect(await trail(their.s, who)).toContain('Link changed');
    expect(await sealed()).toHaveLength(1);

    // And another without the lines above its headings, which nobody has to correct
    const clear = Buffer.from(String(csv(400)).replace('Signed on', 'Signed'));
    server.files.set('/clean.csv', file(clear));
    const clean = await open('https://files.harbour.example/clean.csv');
    await their.s.sources.reconnect(who, { id, connection: clean.id });
    // One column has another name, which is asked about as always. The others were found
    const asked = await settled(their.s, who, id);
    expect(asked.change?.tables[0]?.missing).toMatchObject([{ name: 'Signed on', match: { name: 'Signed' } }]);
    await their.s.sources.settle(who, answer(asked));
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', copy: 3, rows: 30 });
  });

  it('keeps the row that somebody chose when the one above it has a few of the same names', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `C-${i + 1},Client ${i + 1},${100 + i},${20 + i},Active`);
    const groups = ['Client,,Fees,,Status', 'Client ID,Client,Monthly,Setup,Status', ...rows].join('\n');
    server.files.set(PATH, file(Buffer.from(groups)));
    const first = await open();
    expect(first.found?.tables[0]).toMatchObject({ heading_row: 1 });
    await their.s.connections.again(who, first.id, { heading_row: 2 });
    const { id } = await add(await looked(first.id));
    await their.s.sources.reconnect(who, { id, connection: (await open()).id });
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', rows: 30, change: null });
  });
});
