import { Readable } from 'node:stream';
import { z } from 'zod';
import { inside, known, nothing, type Route, route, text } from './route.ts';

const id = z.strictObject({ id: text });
const ids = z.array(z.string().max(4000)).max(100);
const done = { saved: true };
const whole = z.number().int();
const times = { singleDays: whole, runMonths: whole, copyMonths: whole, trailMonths: whole };
/** The times that the person saw. */
const seen = { seen: z.strictObject(times) };

/** How long data is kept, a copy of everything about one record, and erasing it (15.1). */
export const privacy: Record<string, Route<unknown>> = {
  'GET /privacy': route('privacy', nothing, async ({ privacy, auth }, place) => {
    const page = await privacy.page(inside(place));
    const named = await known(
      auth,
      place,
      page.erasures.map((e) => e.person),
    );
    return { ...page, erasures: page.erasures.map(named) };
  }),
  'POST /privacy/keep': route(
    'config',
    z.strictObject({ ...seen, ...times }),
    async ({ privacy, auth }, place, form) => {
      // What is older than this is gone after the next night
      auth.recentlyProved(place.session);
      await privacy.keepFor(inside(place), form);
      return done;
    },
  ),
  'POST /privacy/look': route(
    'privacy',
    z.strictObject({ goal: text, record: text, kind: z.enum(['export', 'erasure']) }),
    ({ privacy, auth }, place, form) => {
      if (form.kind === 'export') auth.recentlyProved(place.session);
      return privacy.look(inside(place), form);
    },
  ),
  'GET /privacy/request': route('privacy', id, async ({ privacy, auth }, place, form) => {
    const found = await privacy.request(inside(place), form.id);
    return (await known(auth, place, [found.person]))(found);
  }),
  'POST /privacy/choose': route(
    'privacy',
    z.strictObject({ id: text, same: ids, other: ids, rest: z.enum(['same', 'other']).optional() }),
    async ({ privacy }, place, form) => {
      await privacy.choose(inside(place), form);
      return done;
    },
  ),
  'GET /privacy/sent': route('privacy', z.strictObject({ table: text }), ({ privacy }, place, form) =>
    privacy.sent(inside(place), form.table),
  ),
  'POST /privacy/discard': route(
    'privacy',
    z.strictObject({ table: text, at: z.iso.datetime() }),
    async ({ privacy, auth }, place, form) => {
      auth.recentlyProved(place.session);
      await privacy.discard(inside(place), form);
      return done;
    },
  ),
  // Whoever is let in is in every copy from then on
  'POST /privacy/let-in': route(
    'privacy',
    z.strictObject({ table: text, id: text }),
    async ({ privacy, auth }, place, form) => {
      auth.recentlyProved(place.session);
      await privacy.letIn(inside(place), form);
      return done;
    },
  ),
  'POST /privacy/erase': route(
    'privacy',
    z.strictObject({ id: text, typed: text }),
    async ({ privacy, auth }, place, form) => {
      auth.recentlyProved(place.session);
      await privacy.confirm(inside(place), form);
      return done;
    },
  ),
  'POST /privacy/again': route('privacy', id, async ({ privacy, auth }, place, form) => {
    auth.recentlyProved(place.session);
    await privacy.again(inside(place), form.id);
    return done;
  }),
  'POST /privacy/close': route('privacy', id, async ({ privacy }, place, form) => {
    await privacy.close(inside(place), form.id);
    return done;
  }),
  // Written down, because everything about somebody leaves ChurnGrid with it
  'POST /privacy/download': route('privacy', id, async ({ privacy, auth }, place, form) => {
    auth.recentlyProved(place.session);
    const { body } = await privacy.download(inside(place), form.id);
    return new Response(Readable.toWeb(Readable.from(body)) as ReadableStream, {
      headers: { 'content-type': 'application/json' },
    });
  }),
};
