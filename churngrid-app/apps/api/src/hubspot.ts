import { HUBSPOT_KINDS } from '@churngrid/contract';
import { z } from 'zod';
import { inside, known, mayReach, nothing, type Route, route, text } from './route.ts';

const record = z.enum(HUBSPOT_KINDS);
/** The connection to HubSpot, and which record answers which question (FR-130, FR-133, FR-138). */
export const hubspot: Record<string, Route<unknown>> = {
  'GET /hubspot': route('read', nothing, async ({ auth, hubspot, evaluations }, place) => {
    const page = await hubspot.read(inside(place));
    const recent = await evaluations.recent(inside(place));
    const named = await known(auth, place, [page.connection?.person]);
    return { ...page, recent, connection: page.connection && named(page.connection) };
  }),
  'POST /hubspot/connect': route('keys', nothing, ({ hubspot }, place) => hubspot.begin(inside(place))),
  'POST /hubspot/connected': route(
    'keys',
    z.strictObject({ code: z.string().min(1).max(2000), state: text }),
    ({ hubspot }, place, form) => {
      mayReach(place);
      return hubspot.finish(inside(place), form);
    },
  ),
  'POST /hubspot/disconnect': route('keys', nothing, ({ hubspot }, place) => hubspot.disconnect(inside(place))),
  'GET /hubspot/properties/one': route('keys', z.strictObject({ record }), async ({ hubspot }, place, form) => {
    mayReach(place);
    return { properties: await hubspot.properties(inside(place), form.record) };
  }),
  'POST /hubspot/save': route('keys', z.strictObject({ save: z.boolean() }), async ({ hubspot }, place, form) => {
    await hubspot.setSave(inside(place), form.save);
    return { saved: true };
  }),
  'POST /hubspot/maps': route(
    'keys',
    z.strictObject({ record, goal: text, property: text }),
    async ({ hubspot }, place, form) => {
      mayReach(place);
      await hubspot.setMap(inside(place), form);
      return { saved: true };
    },
  ),
  'POST /hubspot/maps/remove': route('keys', z.strictObject({ record }), async ({ hubspot }, place, form) => {
    await hubspot.dropMap(inside(place), form.record);
    return { removed: true };
  }),
};
