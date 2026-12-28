/* A made-up company with company sign-on, for the tests of it. Whoever imports this gets a database of their own. */
import type { Role } from '@churngrid/contract';
import { StandInOidc, StandInSaml } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import type { Place, Session } from '../src/index.ts';
import { start } from './start.ts';

/** What a test may change. The libraries that check answers look at the real time, so `ahead` is only for our own. */
export const world: {
  ahead: number;
  /** Something that happens while the provider is asked for a token, or the DNS for a text record. */
  meanwhile: (() => Promise<unknown>) | undefined;
} = { ahead: 0, meanwhile: undefined };
export let on: Awaited<ReturnType<typeof start>>;
export let saml: StandInSaml;
export const oidc = new StandInOidc('https://oidc.harbour.example');
export const google = new StandInOidc('https://accounts.google.com');
export const records: Record<string, string[] | Error> = {};
beforeAll(async () => {
  saml = await StandInSaml.make();
  on = await start({
    now: () => new Date(Date.now() + world.ahead),
    outside: {
      texts: async (_, name) => {
        await world.meanwhile?.();
        const found = records[name];
        if (found instanceof Error) throw found;
        return found ?? [];
      },
      send: async (_, request) => {
        if (request.url === saml.issuer) return { status: 200, headers: {}, body: saml.metadata() };
        if (request.method === 'POST') await world.meanwhile?.();
        return (request.url.startsWith(google.issuer) ? google : oidc).send(request);
      },
    },
  });
});
afterAll(() => on?.t.stop());
beforeEach(() => {
  world.ahead = 0;
  oidc.faults = {};
  google.faults = {};
  oidc.down = false;
  world.meanwhile = undefined;
});

let n = 0;
export const next = () => ++n;
export const signOn = () => on.auth.signOn;
export const enter = async (session: Session, orgId: string): Promise<Place> => {
  const place = await on.auth.organisations.enter(session, orgId, on.from());
  if (!place) throw new Error('Not in this organisation');
  return place;
};
/** An organisation with a proved domain of its own, before it has a provider. */
export const organisation = async () => {
  const who = await on.join();
  const { key } = await on.auth.second.begin(who.session, on.from());
  const done = await on.auth.second.confirm(who.session, on.code(key), on.from());
  const place = await enter(done.session, who.orgId);
  const domain = `firm${next()}.example`;
  await signOn().addDomain(place, domain);
  const [added] = (await signOn().read(place)).domains;
  const record = added?.record ?? '';
  records[`_churngrid.${domain}`] = [record];
  await signOn().checkDomain(place, domain);
  return { ...who, ...done, key, place, domain, record, owner: done.session.user.id };
};
export type Made = Awaited<ReturnType<typeof organisation>>;
export const useSaml = (place: Place) =>
  signOn().setProvider(place, { protocol: 'saml', name: 'Harbour ID', metadata: saml.metadata() });
export const useOidc = (place: Place, from = oidc) =>
  signOn().setProvider(place, {
    protocol: 'oidc',
    name: 'Harbour ID',
    issuer: from.issuer,
    clientId: from.clientId,
    secret: from.secret,
  });
export type Trip = { address: string; secret: string };
export const comeBack = (place: Pick<Place, 'tenant'>, trip: Trip, email: string, faults = {}) =>
  signOn().finish(
    place.tenant.orgId,
    trip.secret,
    trip.address.startsWith(saml.entry)
      ? { saml: saml.answer({ ...StandInSaml.read(trip.address), email }, faults) }
      : { oidc: new URL((trip.address.startsWith(google.issuer) ? google : oidc).approve(trip.address, email)).search },
    on.from(),
  );
export const test = async (place: Place, email: string) => comeBack(place, await signOn().test(place), email);
export const usual = { on: true, required: false, firstRole: 'viewer' as const };
/** Tested and switched on. */
export const ready = async (use = useSaml) => {
  const org = await organisation();
  await use(org.place);
  expect(await test(org.place, `it@${org.domain}`)).toEqual({ kind: 'test' });
  await signOn().set(org.place, usual);
  return org;
};
export const signIn = async (org: Made, email: string, faults = {}) =>
  comeBack(org.place, await signOn().begin(email, on.from()), email, faults);
/** Somebody whose provider gives another address than the one they typed. */
export const signIn2 = async (org: Made, email: string) =>
  comeBack(org.place, await signOn().begin(`x@${org.domain}`, on.from()), email);
export const signedIn = async (org: Made, email = `person${next()}@${org.domain}`, faults = {}) => {
  const done = await signIn(org, email, faults);
  if (!done.signedIn) throw new Error(`Refused: ${done.fault}`);
  return { ...done.signedIn, email };
};
/** Somebody invited who joined with a password and two steps. */
export const joined = async (place: Place, email: string, role: Role = 'analyst') => {
  await on.auth.organisations.invite(place, { name: 'Robin Hale', email, role });
  const link = (await on.post()).findLast((m) => m.to === email)?.text.match(/invite#(\S+)/)?.[1] ?? '';
  await on.auth.organisations.accept(link, { name: 'Robin Hale', password: 'otter candle bridge 42' }, on.from());
  const { session } = await on.signIn(email);
  const { key } = await on.auth.second.begin(session, on.from());
  return { ...(await on.auth.second.confirm(session, on.code(key), on.from())), key };
};

let kept: Promise<Made> | undefined;
export const shared = () => {
  kept ??= ready();
  return kept;
};
