import { randomBytes } from 'node:crypto';
import { read } from '@churngrid/ledger';
import { ACTOR, QUICK, startDatabase } from '@churngrid/testing';
import { LocalKey, Vault } from '@churngrid/vault';
import { Auth, AuthFault, type AuthOptions, type Mail, type Session } from '../src/index.ts';
import { codeAt, stepAt } from '../src/totp.ts';

/** For tests that ask nobody. */
export const NOTHING_OUTSIDE: AuthOptions['outside'] = {
  texts: async () => [],
  send: async () => Promise.reject(new Error('Nothing is outside in this test')),
};
const PASSWORD = 'otter candle bridge 42';
/** Accounts on a throwaway database, with a clock that only moves when it is told to. */
export async function start(options: Partial<AuthOptions> = {}) {
  const t = await startDatabase();
  let clock = Date.parse('2026-03-02T09:00:00Z');
  const now = () => options.now?.().getTime() ?? clock;
  const vault = new Vault(new LocalKey(randomBytes(32)));
  const auth = new Auth({
    db: t.db,
    vault,
    outside: NOTHING_OUTSIDE,
    address: 'https://churngrid.example',
    breached: async () => false,
    now: () => new Date(clock),
    evenMs: 0,
    passwordCost: QUICK,
    ...options,
  });
  let n = 0;
  let box: Mail[] = [];
  const pass = (minutes: number) => {
    clock += minutes * 60_000;
  };
  const from = () => ({ address: `198.51.100.${n % 250}`, agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' });
  const code = (key: string, steps = 0) => codeAt(key, stepAt(new Date(now())) + steps);
  const wrong = (key: string) => {
    const near = [-1, 0, 1].map((d) => code(key, d));
    return ['000000', '000001', '000002', '000003'].find((c) => !near.includes(c)) ?? '';
  };
  const fault = (work: Promise<unknown>) =>
    work.then(
      () => {
        throw new Error('It was allowed');
      },
      (e) => {
        if (!(e instanceof AuthFault)) throw e;
        return e;
      },
    );
  const post = async () => {
    box = [];
    await auth.sendWaiting(async (mail) => void box.push(mail));
    return box;
  };
  const signIn = (email: string, device?: string) => auth.signIn({ email, password: PASSWORD }, from(), device);
  const join = async () => {
    const email = `second${++n}@harbour.example`;
    await auth.signUp({ organisation: 'Harbour IT Support', name: 'Marta Ellis', email, password: PASSWORD }, from());
    const mail = (await post()).find((m) => m.to === email);
    await auth.confirm(mail?.text.match(/#(\S+)/)?.[1] ?? '', from());
    const { session } = await signIn(email);
    const [org] = await auth.organisations.list(session, from());
    return { email, session, orgId: org?.id ?? '' };
  };
  /** Somebody whose app is set up, half a minute later, so that a new code can be used. */
  const ready = async () => {
    const who = await join();
    const { key } = await auth.second.begin(who.session, from());
    const done = await auth.second.confirm(who.session, code(key), from());
    await post();
    pass(1);
    return { ...who, key, ...done };
  };
  const give = (session: Session, value: string, trust = false) =>
    auth.second.finish(session, { kind: 'code', code: value, trust }, from());
  const recover = (session: Session, value: string) =>
    auth.second.finish(session, { kind: 'recovery', code: value, trust: false }, from());
  const trail = (orgId: string) =>
    t.db.withTenant({ orgId, actor: ACTOR }, async (tx) => (await read(tx)).map((e) => `${e.type}: ${e.text}`));
  return { t, auth, vault, pass, from, code, wrong, fault, post, signIn, join, ready, give, recover, trail, now };
}
