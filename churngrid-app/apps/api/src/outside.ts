import type { Place } from '@churngrid/auth';
import { Fault } from '@churngrid/contract';
import { z } from 'zod';
import { PerMinute } from './answers.ts';
import { inside, known, nothing, type Route, route } from './route.ts';

/** A key is tried over there before it is kept, so an organisation can do it only so often. */
const tries = new PerMinute(10);
const mayTry = ({ tenant }: Place) => {
  const wait = tries.over(tenant.orgId);
  if (wait)
    throw new Fault('too-many-requests', `Many keys were tried just now. Wait ${wait} seconds and try again.`, {
      wait,
    });
};
const key = z.string().max(400);
/** In pounds a month. */
const limit = z.number();
/** Services outside ChurnGrid that a workspace can switch on, each with its own key (FR-57, FR-59). */
export const outside: Record<string, Route<unknown>> = {
  'GET /outside': route('read', nothing, async ({ auth, enrich }, place) => {
    const { companies, jev } = await enrich.page(inside(place));
    const named = await known(auth, place, [companies?.person, jev?.person]);
    return { companies: companies && named(companies), jev: jev && named(jev) };
  }),
  'POST /outside/companies': route('keys', z.strictObject({ key }), async ({ auth, enrich }, place, form) => {
    auth.recentlyProved(place.session);
    mayTry(place);
    await enrich.setCompanies(inside(place), form);
    return { saved: true };
  }),
  'POST /outside/companies/off': route('keys', nothing, async ({ enrich }, place) => {
    await enrich.dropCompanies(inside(place));
    return { saved: true };
  }),
  'POST /outside/jev': route('keys', z.strictObject({ key, limit }), async ({ auth, enrich }, place, form) => {
    auth.recentlyProved(place.session);
    mayTry(place);
    await enrich.setJev(inside(place), form);
    return { saved: true };
  }),
  'POST /outside/jev/limit': route('keys', z.strictObject({ limit }), async ({ enrich }, place, form) => {
    await enrich.limitJev(inside(place), form);
    return { saved: true };
  }),
  'POST /outside/jev/off': route('keys', nothing, async ({ enrich }, place) => {
    await enrich.dropJev(inside(place));
    return { saved: true };
  }),
};
