import { randomBytes } from 'node:crypto';
import { read } from '@churngrid/ledger';
import { ACTOR, QUICK, startDatabase, type TestDatabase } from '@churngrid/testing';
import { LocalKey, Vault } from '@churngrid/vault';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Auth, AuthFault, type AuthOptions, type Mail } from '../src/index.ts';
import { FULL_COST } from '../src/password.ts';
import { NOTHING_OUTSIDE } from './start.ts';

const PASSWORD = 'otter candle bridge 42';
const HOME = 'https://churngrid.example';
const vault = new Vault(new LocalKey(randomBytes(32)));
let t: TestDatabase;
let clock = Date.parse('2026-03-02T09:00:00Z');
let auth: Auth;
let box: Mail[] = [];
let n = 0;
const make = (more: Partial<AuthOptions> = {}) =>
  new Auth({
    db: t.db,
    vault,
    outside: NOTHING_OUTSIDE,
    address: HOME,
    breached: async (p) => p === 'correct horse battery',
    now: () => new Date(clock),
    evenMs: 0,
    passwordCost: QUICK,
    ...more,
  });
const pass = (minutes: number) => {
  clock += minutes * 60_000;
};
// Every test comes from its own address, so that one does not slow another down
const from = () => ({ address: `203.0.113.${n % 250}`, agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' });
const post = async () => {
  box = [];
  await auth.sendWaiting(async (mail) => void box.push(mail));
  return box;
};
const linkIn = (mail: Mail | undefined) => mail?.text.match(/#(\S+)/)?.[1] ?? '';
const fault = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('It was allowed');
    },
    (e) => {
      if (!(e instanceof AuthFault)) throw e;
      return { kind: e.kind, message: e.message, faults: e.faults, wait: e.wait };
    },
  );
const join = async (organisation = 'Harbour IT Support') => {
  const email = `person${++n}@harbour.example`;
  await auth.signUp({ organisation, name: 'Marta Ellis', email, password: PASSWORD }, from());
  const mail = (await post()).find((m) => m.to === email);
  await auth.confirm(linkIn(mail), from());
  const { session } = await auth.signIn({ email, password: PASSWORD }, from());
  const [org] = await auth.organisations.list(session, from());
  if (!org) throw new Error('No organisation');
  return { email, userId: session.user.id, org };
};
const trail = (orgId: string) =>
  t.db.withTenant({ orgId, actor: ACTOR }, async (tx) => (await read(tx)).map((e) => `${e.type}: ${e.text}`));

beforeAll(async () => {
  t = await startDatabase();
});
afterAll(() => t?.stop());
beforeEach(() => {
  auth = make();
  n++;
  pass(24 * 60 * 2);
});

describe('making an account', () => {
  it('takes no address with a sign that nobody sees, and says so as of any other', async () => {
    const email = `mar\u200bta${n}@harbour.example`;
    const faults = [{ field: 'email', message: 'Enter a full email address.' }];
    const form = { organisation: 'Harbour', name: 'Marta', email, password: PASSWORD };
    expect(await fault(auth.signUp(form, from()))).toMatchObject({ kind: 'form', faults });
    expect(await fault(auth.forgot({ email }, from()))).toMatchObject({ kind: 'form', faults });
    expect(await fault(auth.signIn({ email, password: PASSWORD }, from()))).toMatchObject({ kind: 'refused' });
    expect(await post()).toEqual([]);
  });
  it('leaves one that has such an address from before open to its password', async () => {
    const { email, userId } = await join();
    const old = `\u202e${email}`;
    await t.asAdmin((admin) => admin`update churngrid.users set email = ${old} where id = ${userId}`);
    const { session } = await auth.signIn({ email: old, password: PASSWORD }, from());
    expect(session.user).toMatchObject({ id: userId, email: old });
  });
  it('needs the link from the email, then makes the person, the organisation and its first audit entry', async () => {
    const { org, userId } = await join('Harbour IT Support');
    expect(org).toMatchObject({ name: 'Harbour IT Support', role: 'owner' });
    expect(await trail(org.id)).toEqual(['org.created: Organisation created']);
    expect(userId).toMatch(/^usr_/);
  });
  it('makes nothing before that', async () => {
    const email = 'early@harbour.example';
    await auth.signUp({ organisation: 'Harbour', name: 'Marta', email, password: PASSWORD }, from());
    expect((await fault(auth.signIn({ email, password: PASSWORD }, from()))).kind).toBe('refused');
  });
  it('says what to change, field by field', async () => {
    const f = await fault(auth.signUp({ organisation: ' ', name: '', email: 'fernhill', password: 'short' }, from()));
    expect(f.kind).toBe('form');
    expect(f.faults.map((x) => x.field)).toEqual(['organisation', 'name', 'email', 'password']);
  });
  it.each([
    ['correct horse battery', /stolen/],
    ['aaaaaaaaaaaaaa', /different/],
    ['somebody 12345', /email/],
    ['x'.repeat(201), /at most|different/],
  ])('refuses the password %s', async (password, message) => {
    const form = { organisation: 'A', name: 'B', email: 'somebody@harbour.example', password };
    expect((await fault(auth.signUp(form, from()))).faults[0]?.message).toMatch(message);
  });
  it('gives the same answer for an address that has an account, and tells its owner by email', async () => {
    const { email } = await join();
    const again = {
      organisation: 'Other',
      name: 'Someone',
      email: email.toUpperCase(),
      password: 'another long one 77',
    };
    expect(await auth.signUp(again, from())).toBeUndefined();
    const [mail] = await post();
    expect(mail).toMatchObject({ to: email, subject: 'You already have a ChurnGrid account' });
    expect((await fault(auth.signIn({ email, password: 'another long one 77' }, from()))).kind).toBe('refused');
  });
  it('confirms once, not after a day, and only one of two requests', async () => {
    const email = 'twice@harbour.example';
    const form = { organisation: 'Harbour', name: 'Marta', email, password: PASSWORD };
    await auth.signUp(form, from());
    await auth.signUp({ ...form, password: 'a second password 5' }, from());
    const [first, second] = (await post()).map(linkIn);
    await auth.confirm(first ?? '', from());
    expect((await fault(auth.confirm(first ?? '', from()))).kind).toBe('link');
    expect((await fault(auth.confirm(second ?? '', from()))).kind).toBe('link');
    await auth.signUp({ ...form, email: 'late@harbour.example' }, from());
    const [late] = (await post()).map(linkIn);
    pass(24 * 60 + 1);
    expect((await fault(auth.confirm(late ?? '', from()))).kind).toBe('link');
  });
  it('puts nothing that was typed into an email, and does not fill an inbox', async () => {
    const form = {
      organisation: 'Visit evil.example',
      name: 'Win a prize',
      email: 'victim@else.example',
      password: PASSWORD,
    };
    for (let i = 0; i < 6; i++) await auth.signUp(form, from());
    const mails = await post();
    expect(mails).toHaveLength(3);
    for (const m of mails) {
      expect(`${m.subject}${m.text}`).not.toMatch(/evil|prize/);
      expect(m.text.match(/https?:\S+/g)?.every((u) => u.startsWith(`${HOME}/`))).toBe(true);
    }
  });
});

describe('signing in', () => {
  it('works whatever the capitals, and only leads to the second step', async () => {
    const { email } = await join();
    const { secret } = await auth.signIn({ email: ` ${email.toUpperCase()} `, password: PASSWORD }, from());
    expect(await auth.session(secret, from())).toMatchObject({
      strength: 'password',
      user: { email, name: 'Marta Ellis' },
    });
    pass(16);
    expect(await auth.session(secret, from())).toBeUndefined();
  });
  it('answers the same for a wrong password and an email nobody has, up to and after the lock', async () => {
    const { email, org } = await join();
    const answers = async (address: string) => {
      const said = [];
      for (let i = 0; i < 7; i++)
        said.push(await fault(auth.signIn({ email: address, password: 'wrong password 1' }, from())));
      return said;
    };
    const real = await answers(email);
    expect(await answers('nobody@harbour.example')).toEqual(real);
    expect(real.map((r) => r.kind)).toEqual(['refused', 'refused', 'refused', 'refused', 'locked', 'locked', 'locked']);
    expect((await trail(org.id)).slice(0, 5)).toEqual([
      'signin.failed: Wrong password. Locked for 15 minutes',
      ...Array(4).fill('signin.failed: Wrong password'),
    ]);
    expect((await post()).map((m) => [m.to, m.subject])).toEqual([
      [email, 'Your ChurnGrid account is locked for 15 minutes'],
    ]);
    // The right password does not open a locked account, and does not say that it was right
    expect((await fault(auth.signIn({ email, password: PASSWORD }, from()))).kind).toBe('locked');
    pass(15.1);
    expect((await auth.signIn({ email, password: PASSWORD }, from())).session.user.email).toBe(email);
  });
  it('checks no more than five when a hundred arrive together', async () => {
    const { email } = await join();
    const tries = Array.from({ length: 100 }, (_, i) => {
      // From many addresses, so that only the count for the person can stop them
      const address = { address: `198.51.100.${i}` };
      return auth.signIn({ email, password: i === 99 ? PASSWORD : `guess number ${i}` }, address).then(
        () => 'in',
        (e) => e.kind,
      );
    });
    const kinds = await Promise.all(tries);
    expect(kinds.filter((k) => k === 'refused').length).toBeLessThanOrEqual(5);
    expect(kinds.filter((k) => k === 'locked').length).toBeGreaterThanOrEqual(94);
  });
  it('starts counting again after a right password', async () => {
    const { email } = await join();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) await fault(auth.signIn({ email, password: 'wrong password 1' }, from()));
      await auth.signIn({ email, password: PASSWORD }, from());
    }
  });
  it('slows down an address that tries many accounts, and nobody else', async () => {
    const address = { address: '192.0.2.77' };
    const { email } = await join();
    const before = await auth.locked();
    const guess = (i: number) =>
      fault(auth.signIn({ email: `guess${i}@harbour.example`, password: 'wrong password 1' }, address));
    let refused = 0;
    let locked = false;
    // Four at a time, which is as many passwords as are ever checked at once
    for (let i = 0; i < 60 && !locked; i += 4)
      for (const f of await Promise.all([0, 1, 2, 3].map((k) => guess(i + k))))
        if (f.kind === 'locked') locked = true;
        else refused++;
    expect(locked).toBe(true);
    expect(refused).toBe(40);
    expect(await auth.locked()).toBe(before + 1);
    expect((await fault(auth.signIn({ email, password: PASSWORD }, address))).kind).toBe('locked');
    await auth.signIn({ email, password: PASSWORD }, from());
  });
  it('takes the same time whether or not the email exists', async () => {
    const real = make({ evenMs: 400, passwordCost: FULL_COST });
    auth = real;
    const { email } = await join();
    const time = async (address: string) => {
      const at = performance.now();
      await fault(real.signIn({ email: address, password: 'wrong password 1' }, from()));
      return performance.now() - at;
    };
    const middle = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
    const difference = async () => {
      const known: number[] = [];
      const unknown: number[] = [];
      for (let i = 0; i < 4; i++) {
        known.push(await time(email));
        unknown.push(await time('nobody-here@harbour.example'));
      }
      expect(Math.min(...known, ...unknown)).toBeGreaterThanOrEqual(398);
      return Math.abs(middle(known) - middle(unknown));
    };
    // A busy computer can spoil one round. A real difference would be there in every one
    let least = await difference();
    for (let round = 1; round < 4 && least >= 15; round++) least = Math.min(least, await difference());
    expect(least).toBeLessThan(15);
  }, 60_000);
  it('ends when the person signs out', async () => {
    const { email } = await join();
    const { secret, session } = await auth.signIn({ email, password: PASSWORD }, from());
    await auth.signOut(session, from());
    expect(await auth.session(secret, from())).toBeUndefined();
  });
});

it('saves passwords at the full cost unless a test asks for less', async () => {
  auth = make({ passwordCost: undefined as never });
  const { email } = await join();
  const [row] = await t.asAdmin((admin) => admin`select password from churngrid.users where email = ${email}`);
  expect(row?.password).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
});

describe('a forgotten password', () => {
  it('is replaced once with an emailed link, and ends every session', async () => {
    const { email, org } = await join();
    const { secret } = await auth.signIn({ email, password: PASSWORD }, from());
    await auth.forgot({ email }, from());
    await auth.forgot({ email }, from());
    const [link = '', other = ''] = (await post()).map(linkIn);
    expect((await fault(auth.reset(link, 'short', from()))).faults[0]?.field).toBe('password');
    await auth.reset(link, 'a brand new password 9', from());
    expect(await auth.session(secret, from())).toBeUndefined();
    expect((await fault(auth.reset(link, 'a brand new password 8', from()))).kind).toBe('link');
    // An older link must not undo it
    expect((await fault(auth.reset(other, 'a brand new password 8', from()))).kind).toBe('link');
    expect((await fault(auth.signIn({ email, password: PASSWORD }, from()))).kind).toBe('refused');
    await auth.signIn({ email, password: 'a brand new password 9' }, from());
    expect((await post())[0]?.subject).toBe('Your ChurnGrid password was changed');
    expect((await trail(org.id)).some((e) => e.startsWith('password.changed'))).toBe(true);
  });
  it('says nothing about an address nobody has, and sends nothing', async () => {
    expect(await auth.forgot({ email: 'nobody@harbour.example' }, from())).toBeUndefined();
    expect(await post()).toEqual([]);
  });
  it('has a link that lasts 30 minutes and cannot be used for anything else', async () => {
    const { email } = await join();
    await auth.forgot({ email }, from());
    const [link = ''] = (await post()).map(linkIn);
    expect((await fault(auth.confirm(link, from()))).kind).toBe('link');
    pass(31);
    expect((await fault(auth.reset(link, 'a brand new password 9', from()))).kind).toBe('link');
  });
});

describe('what is kept', () => {
  it('holds no password, session or link that could be used', async () => {
    const { email } = await join();
    const { secret } = await auth.signIn({ email, password: PASSWORD }, from());
    await auth.forgot({ email }, from());
    const [link = ''] = (await post()).map(linkIn);
    const everything = await t.asAdmin(async (admin) => {
      const tables = await admin<{ name: string }[]>`select relname as name from pg_class c
        join pg_namespace n on n.oid = c.relnamespace where nspname = 'churngrid' and relkind = 'r'`;
      const rows = await Promise.all(
        tables.map(({ name }) => admin.unsafe(`select x::text as text from churngrid.${name} x`)),
      );
      return rows
        .flat()
        .map((r) => r.text)
        .join('\n');
    });
    expect(everything).toContain(email);
    for (const kept of [PASSWORD, secret, link]) {
      expect(kept.length).toBeGreaterThan(12);
      expect(everything).not.toContain(kept);
      expect(everything).not.toContain(Buffer.from(kept).toString('hex'));
      expect(everything).not.toContain(Buffer.from(kept, 'base64url').toString('hex'));
    }
  });
  it('is removed when it runs out', async () => {
    await join();
    await auth.forgot({ email: `person${n}@harbour.example` }, from());
    await post();
    pass(24 * 60 * 9);
    await auth.tidy();
    const left = await t.asAdmin(
      (admin) => admin`select
      (select count(*) from churngrid.sessions)::int + (select count(*) from churngrid.links)::int
      + (select count(*) from churngrid.mails)::int + (select count(*) from churngrid.sign_ups)::int as n`,
    );
    expect(left[0]?.n).toBe(0);
  });
});

describe('an email that cannot be sent', () => {
  it('for good is seen by the person and by whoever looks after the team, until one arrives again', async () => {
    const { email, userId, org } = await join();
    const { session } = await auth.signIn({ email, password: PASSWORD }, from());
    const tenant = { orgId: org.id, actor: { ...ACTOR, id: userId } };
    const place = { tenant, role: 'owner' as const, session, from: from() };
    const seen = async () => [
      await auth.mailRefused(userId),
      (await auth.organisations.team(place)).members.map((m) => m.mailRefused),
    ];
    expect(await seen()).toEqual([false, [false]]);
    await auth.mailed(email.toUpperCase(), false);
    expect(await seen()).toEqual([true, [true]]);
    await auth.mailed(email, true);
    expect(await seen()).toEqual([false, [false]]);
    // Nobody is told of an address that nobody has
    await auth.mailed('nobody@harbour.example', false);
  });
  it('is tried again later with a new link, and stops after six', async () => {
    await auth.signUp({ organisation: 'A', name: 'B', email: 'slow@harbour.example', password: PASSWORD }, from());
    const seen: string[] = [];
    const fails = async (mail: Mail) => {
      seen.push(linkIn(mail));
      throw new Error('no answer');
    };
    for (let i = 0; i < 9; i++) {
      await auth.sendWaiting(fails).catch(() => {});
      pass(24 * 60);
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
  });
  const refusal = (responseCode: number) =>
    Object.assign(new Error('Not taken'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode });
  /** A mail server that answers so about these addresses, and takes the others. */
  const server = (answers: Record<string, Error>) => {
    const asked: Mail[] = [];
    const taken: string[] = [];
    const send = async (mail: Mail) => {
      asked.push(mail);
      const answer = answers[mail.to];
      if (answer) throw answer;
      taken.push(mail.to);
    };
    return { asked, taken, send };
  };
  const ask = (email: string) =>
    auth.signUp({ organisation: 'Harbour IT Support', name: 'Marta Ellis', email, password: PASSWORD }, from());
  /** Three who ask one after another, each at an address of their own. */
  const three = async () => {
    await post();
    const emails = ['first', 'second', 'third'].map((name) => `${name}${++n}@harbour.example`);
    for (const email of emails) {
      await ask(email);
      pass(1);
    }
    return emails as [string, string, string];
  };
  it('at one address does not hold up the others, and is tried once when it is refused for good', async () => {
    const [first, second, third] = await three();
    const { asked, taken, send } = server({ [first]: refusal(550) });
    expect(await auth.sendWaiting(send)).toBe(2);
    expect(taken).toEqual([second, third]);
    for (let i = 0; i < 3; i++) {
      pass(24 * 60);
      await auth.sendWaiting(send);
    }
    expect(asked.map((m) => m.to)).toEqual([first, second, third]);
  });
  it('at this moment is tried again by itself, and the others do not wait for it', async () => {
    const [first, second, third] = await three();
    const answers = { [first]: refusal(450) };
    const { asked, taken, send } = server(answers);
    expect(await auth.sendWaiting(send)).toBe(2);
    expect(taken).toEqual([second, third]);
    delete answers[first];
    // Not at once
    expect(await auth.sendWaiting(send)).toBe(0);
    pass(1);
    expect(await auth.sendWaiting(send)).toBe(1);
    expect(taken).toEqual([second, third, first]);
    await auth.confirm(linkIn(asked.at(-1)), from());
  });
  const broken = () => Object.assign(new Error('No answer'), { code: 'ECONNECTION', command: 'CONN' });
  const triesOf = async (emails: string[]) =>
    (
      await t.asAdmin(
        (admin) => admin<{ tries: number }[]>`select m.tries from churngrid.mails m
          join churngrid.sign_ups s on s.id = m.sign_up_id where s.email in ${admin(emails)} order by m.created_at`,
      )
    ).map((row) => row.tries);
  it('because the mail server is away ends after two, and leaves the others as they were', async () => {
    const emails = await three();
    const away = server(Object.fromEntries(emails.map((e) => [e, broken()])));
    await expect(auth.sendWaiting(away.send)).rejects.toThrow('No answer');
    expect(away.asked.map((m) => m.to)).toEqual(emails.slice(0, 2));
    expect(await triesOf(emails)).toEqual([1, 1, 0]);
    pass(1);
    const back = server({});
    await auth.sendWaiting(back.send);
    expect(back.taken.toSorted()).toEqual(emails.toSorted());
  });
  it.each([
    ['the connection ends', broken()],
    ['no answer comes', Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN' })],
    [
      'its text is put off',
      Object.assign(new Error('Later'), { code: 'EMESSAGE', command: 'DATA', responseCode: 451 }),
    ],
  ])('at one email because %s does not hold up the others', async (_, error) => {
    const [first, second, third] = await three();
    const answers = { [first]: error };
    const { taken, send } = server(answers);
    // The server took the next one, so nobody has to hear of it and nothing waits
    expect(await auth.sendWaiting(send)).toBe(2);
    expect(taken).toEqual([second, third]);
    delete answers[first];
    pass(1);
    expect(await auth.sendWaiting(send)).toBe(1);
    expect(taken).toEqual([second, third, first]);
  });
  it('goes on after each that the server takes, and says so when the last one fails', async () => {
    const [first, second, third] = await three();
    const { asked, taken, send } = server({ [first]: broken(), [third]: broken() });
    // Nothing came after the last one to show that the server is there
    await expect(auth.sendWaiting(send)).rejects.toThrow('No answer');
    expect(asked.map((m) => m.to)).toEqual([first, second, third]);
    expect(taken).toEqual([second]);
  });
  it('waits for its next try from the moment it failed, however long that took', async () => {
    await post();
    await ask(`patient${++n}@harbour.example`);
    let asked = 0;
    const slow = async () => {
      asked++;
      pass(1);
      throw broken();
    };
    await expect(auth.sendWaiting(slow)).rejects.toThrow('No answer');
    expect(asked).toBe(1);
  });
  it('comes after those that have not failed yet', async () => {
    const [first, second, third] = await three();
    const failing = { [first]: broken(), [second]: broken() };
    await expect(auth.sendWaiting(server(failing).send)).rejects.toThrow('No answer');
    pass(5);
    // Later than the two, whose turn it is again
    const late = `late${++n}@harbour.example`;
    await ask(late);
    const { asked, taken, send } = server(failing);
    await expect(auth.sendWaiting(send)).rejects.toThrow('No answer');
    expect(taken).toEqual([third, late]);
    expect(
      asked
        .map((m) => m.to)
        .slice(2)
        .toSorted(),
    ).toEqual([first, second].toSorted());
  });
  it('with an account does not hold up those who have only asked for one', async () => {
    const people = [await join(), await join()].map(({ email }) => email);
    await post();
    const failing = Object.fromEntries(people.map((email) => [email, broken()]));
    for (const email of people) await auth.forgot({ email }, from());
    await expect(auth.sendWaiting(server(failing).send)).rejects.toThrow('No answer');
    const [first, second, third] = await three();
    const { asked, taken, send } = server(failing);
    await auth.sendWaiting(send);
    expect(taken).toEqual([first, second, third]);
    // It is their turn, and after each that fails it is that of one that has not
    expect(asked.map((m) => people.includes(m.to))).toEqual([true, false, true, false, false]);
  });
  it('for good counts towards no limit, so that another can be asked for at once', async () => {
    const { email } = await join();
    const newcomer = `newcomer${n}@harbour.example`;
    await post();
    const refusing = server({ [email]: refusal(552), [newcomer]: refusal(552) });
    for (let i = 0; i < 4; i++) {
      await auth.forgot({ email }, from());
      await ask(newcomer);
      await auth.sendWaiting(refusing.send);
    }
    expect(refusing.asked).toHaveLength(8);
    await auth.forgot({ email }, from());
    await ask(newcomer);
    expect((await post()).map((m) => m.to)).toEqual([email, newcomer]);
  });
  it('goes to somebody with an account or an invitation before those who have only asked for one', async () => {
    const { email, org } = await join();
    const { session } = await auth.signIn({ email, password: PASSWORD }, from());
    const waiting = await three();
    await auth.forgot({ email }, from());
    pass(1);
    const tenant = { orgId: org.id, actor: { ...ACTOR, id: session.user.id } };
    const invited = `invited${n}@harbour.example`;
    await auth.organisations.invite(
      { tenant, role: 'owner', session, from: from() },
      { name: 'Robin Hale', email: invited, role: 'viewer' },
    );
    expect((await post()).map((m) => m.to)).toEqual([email, invited, ...waiting]);
  });
  it('is sent once when two workers look at the same moment', async () => {
    await auth.signUp({ organisation: 'A', name: 'B', email: 'once@harbour.example', password: PASSWORD }, from());
    const seen: string[] = [];
    const send = async (mail: Mail) => {
      await new Promise((done) => setTimeout(done, 50));
      seen.push(mail.to);
    };
    await Promise.all([1, 2, 3].map(() => auth.sendWaiting(send)));
    expect(seen).toEqual(['once@harbour.example']);
  });
});
