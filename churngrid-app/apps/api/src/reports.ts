import { Month } from '@churngrid/contract';
import { z } from 'zod';
import { inside, known, type Route, route, text } from './route.ts';

const done = { saved: true };
const id = z.strictObject({ id: text });

/** The monthly report (FR-160, FR-161). */
export const reports: Record<string, Route<unknown>> = {
  'GET /reports': route('read', z.strictObject({ goal: text.optional() }), async ({ reports, auth }, place, form) => {
    const page = await reports.page(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      page.reports.map((r) => r.person),
    );
    return { ...page, reports: page.reports.map(named) };
  }),
  'GET /reports/one': route('read', id, async ({ reports, auth }, place, form) => {
    const found = await reports.report(inside(place), form.id);
    return (await known(auth, place, [found.person]))(found);
  }),
  'POST /reports/make': route(
    'build',
    z.strictObject({ goal: text, month: Month }),
    async ({ reports }, place, form) => {
      await reports.make(inside(place), form);
      return done;
    },
  ),
  'POST /reports/stop': route('build', z.strictObject({ goal: text }), async ({ reports }, place, form) => {
    await reports.stop(inside(place), form);
    return done;
  }),
  'POST /reports/settings': route(
    'config',
    z.strictObject({ goal: text, auto: z.boolean().optional(), names: z.boolean().optional() }),
    async ({ reports }, place, form) => {
      await reports.set(inside(place), form);
      return done;
    },
  ),
  'POST /reports/people': route(
    'config',
    z.strictObject({ goal: text, person: text, told: z.boolean() }),
    async ({ reports }, place, form) => {
      await reports.tell(inside(place), form);
      return done;
    },
  ),
  // Written down, because it leaves ChurnGrid with whoever has it
  'POST /reports/download': route('read', id, async ({ reports }, place, form) => {
    const file = await reports.download(inside(place), form.id);
    return new Response(new Uint8Array(file), { headers: { 'content-type': 'application/pdf' } });
  }),
};
