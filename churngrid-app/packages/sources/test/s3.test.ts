/** Files in a bucket: a real server for them over TLS, through a real guard. Only the service that lends roles is made up. */
import type { ConnectProblem } from '@churngrid/contract';
import { ROLES, startBucket, THEIR_HOST, type TheirBucket } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Chosen, Connections, type SignIn } from '../src/index.ts';
import { problemOf } from '../src/problems.ts';
import { answer, everything, fault, settled, somebody, trail, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

let their: Awaited<ReturnType<typeof startTheirs>>;
let b: TheirBucket;
let who: Workspace;
let port: number;
beforeAll(async () => {
  b = await startBucket((id) => id === who.orgId);
  their = await startTheirs(() => who, [], b);
  port = their.s.guard.open(b.port);
});
afterAll(async () => {
  await their?.stop();
  await b?.stop();
});
beforeEach(async () => {
  who = await somebody(their.s.t.db);
});

/** With a key, at a service that has an authority of its own. */
const signIn = (folder: string, more: Partial<SignIn> = {}): SignIn => ({
  kind: 's3',
  host: `https://${THEIR_HOST}:${port}`,
  port: 0,
  database: b.bucket,
  user: b.keyId,
  password: b.secret,
  authority: b.certificate,
  region: 'eu-west-2',
  folder,
  ...more,
});
/** With a role, at Amazon. */
const borrow = (folder: string, user = ROLES.good) => signIn(folder, { host: '', user, password: '', authority: '' });
const add = async (form: SignIn, only: string[], name = 'Exports', columns?: Chosen['columns']) => {
  const state = await their.connect(form);
  const tables = everything(state)
    .filter((t) => only.includes(t.name ?? ''))
    .map((t) => ({ ...t, columns: columns ?? t.columns }));
  const { id } = await their.s.sources.add(who, { connection: state.id, name, tables });
  return settled(their.s, who, id);
};
const visits = (from: number, to: number, seats = 4) =>
  ['id,seats,note', ...Array.from({ length: to - from + 1 }, (_, i) => `${from + i},${seats},Visit ${from + i}`)].join(
    '\n',
  );
/** The time a file was written is told in seconds, and two in the same one are read again to be safe. */
const later = () => new Promise((done) => setTimeout(done, 1100));

describe('a bucket', () => {
  it('is looked at, copied, and read one record at a time', async () => {
    await b.put('one/clients.csv', 'id,Company Name,seats\n1,Fernhill,4\n17,Harbour IT Support,9\n');
    await b.put('one/visits/2026-01.csv', visits(1, 50));
    await b.put('one/visits/2026-02.csv', visits(51, 90));
    await b.put('elsewhere/secret.csv', 'a,b\n1,2\n');
    for (const form of [signIn('/one/'), borrow('one')]) {
      const state = await their.connect(form);
      expect(state).toMatchObject({ status: 'ready', name: b.bucket, problem: null });
      expect(state.found?.tables.map((t) => [t.name, t.columns.length])).toEqual([
        ['clients.csv', 3],
        ['visits', 3],
      ]);
      const page = await add(form, ['clients.csv', 'visits'], `Exports ${form.user}`);
      expect(page).toMatchObject({ kind: 's3', status: 'ok', detail: `s3://${b.bucket}/one/`, rows: 92 });
      expect(await their.record(page.id, '17')).toMatchObject([{ 'Company Name': 'Harbour IT Support', seats: 9 }]);
      // The form shows what is used now, but for the secret
      const { now } = await their.s.connections.about(who, page.id);
      expect(now).toEqual({
        ...{ kind: 's3', host: form.host && THEIR_HOST, port: form.host ? port : 443, database: b.bucket },
        ...{
          user: form.user,
          authority: form.authority && `${b.certificate.trim()}\n`,
          region: 'eu-west-2',
          folder: 'one/',
        },
      });
      await their.s.sources.remove(who, page.id);
    }
  });

  it('is asked only for new files, and the copy is the same as one made afresh', async () => {
    await b.put('two/visits/1.csv', visits(1, 50));
    // The types are suggested from the newest file, which is another one later on
    const columns = everything(await their.connect(signIn('two')))[0]?.columns;
    const { id } = await add(signIn('two'), ['visits']);
    const same = async () => {
      const { id: other } = await add(signIn('two'), ['visits'], 'Made afresh', columns);
      expect(await their.contents(id)).toBe(await their.contents(other));
      await their.s.sources.remove(who, other);
    };
    expect(await their.sync(id)).toMatchObject({ status: 'ok', same: true, asked: 0, rows: 50 });
    await later();
    await b.put('two/visits/2.csv', visits(51, 60));
    expect(await their.sync(id)).toMatchObject({ rows: 60, asked: 10, copies: [{ number: 2 }, { number: 1 }] });
    await same();
    // A file that is written over, or goes, takes its rows with it
    await b.put('two/visits/1.csv', visits(1, 40, 5));
    expect(await their.sync(id)).toMatchObject({ rows: 50, asked: 50 });
    expect(await their.record(id, '7')).toMatchObject([{ seats: 5 }]);
    await b.remove('two/visits/2.csv');
    expect(await their.sync(id)).toMatchObject({ rows: 40 });
    await same();
  });

  it('stops when a column has another name, and goes on once somebody has said so', async () => {
    const scores = (name: string) =>
      [`id,${name}`, ...Array.from({ length: 200 }, (_, i) => `${i},${i % 9}`)].join('\n');
    await b.put('three/scores.csv', scores('score'));
    const { id } = await add(signIn('three'), ['scores.csv']);
    await b.put('three/scores.csv', scores('rating'));
    const stopped = await their.sync(id);
    expect(stopped).toMatchObject({ status: 'changed', copy: 1 });
    expect(stopped.change?.tables).toMatchObject([
      { missing: [{ name: 'score', match: { name: 'rating', share: 100 } }] },
    ]);
    await their.s.sources.settle(who, answer(stopped));
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'ok', copy: 2 });
    expect(await their.record(id, '5')).toMatchObject([{ score: 5 }]);
    await b.remove('three/scores.csv');
    await b.put('three/other.csv', scores('score'));
    expect((await their.sync(id)).problem?.title).toBe('There is nothing called “scores.csv” any more');
  });

  it('says how far a connection got that fails, and never what the service said', async () => {
    await b.put('four/letter.docx', 'x');
    await b.put('four/broken.xlsx', 'PK, but not a workbook');
    Object.assign(their.s.guard.names, {
      'inside.example': ['10.0.0.5'],
      'other.example': their.s.guard.names[THEIR_HOST],
    });
    const cases: [ConnectProblem, SignIn][] = [
      ['name-not-found', signIn('', { host: 'nowhere.example' })],
      ['address-refused', signIn('', { host: 'inside.example' })],
      ['address-refused', signIn('', { host: '169.254.169.254' })],
      ['no-answer', signIn('', { host: `${THEIR_HOST}:5999` })],
      ['certificate-refused', signIn('', { host: `https://other.example:${port}` })],
      ['sign-in-refused', signIn('', { password: 'wrong' })],
      ['sign-in-refused', signIn('', { user: 'nobody' })],
      ['no-such-database', signIn('', { database: 'no-such-bucket' })],
      ['nothing-readable', signIn('nothing/here')],
      ['nothing-readable', signIn('four')],
      ['sign-in-refused', borrow('', 'arn:aws:iam::000000000000:role/no-such-role')],
      ['open-to-anyone', borrow('one', ROLES.open)],
    ];
    const got = await Promise.all(cases.map(async ([, form]) => (await their.connect(form)).problem));
    expect(got).toEqual(cases.map(([failed, form]) => problemOf(failed, { kind: 's3', username: form.user })));
    expect((await trail(their.s, who)).every((text) => text.startsWith('Connection refused: '))).toBe(true);
  });

  it('is not asked when the form cannot be right', async () => {
    const wrong = (form: SignIn) => fault(their.s.connections.start(who, form));
    expect(await wrong(signIn('', { database: 's3://exports' }))).toBe(
      'Enter the name of the bucket alone, as in “exports”.',
    );
    expect(await wrong(signIn('', { region: 'London, UK' }))).toBe('Enter the region, such as eu-west-2.');
    expect(await wrong(signIn('', { host: 'http://files.example' }))).toBe('ChurnGrid only connects over https.');
    expect(await wrong(signIn('', { host: 'files.example:22' }))).toBe('This port belongs to another kind of service.');
    expect(await wrong(signIn('', { password: '' }))).toBe('Enter the secret of the key.');
    expect(await wrong(signIn('', { user: ROLES.good }))).toBe('Enter the ID of the key.');
    expect(await wrong(signIn('', { host: '' }))).toContain('Enter the ARN of the role');
    // An installation without an identity of its own at Amazon asks for a key there
    const { roles: _, ...without } = their.s.parts;
    const plain = new Connections(without);
    expect((await plain.about(who)).trust).toBeNull();
    expect(await fault(plain.start(who, borrow('')))).toBe('Enter the ID of the key.');
  });
});
