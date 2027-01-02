import { z } from 'zod';
import { inside, known, type Route, route, text } from './route.ts';

const goal = { goal: text };
/** The version that the person saw. */
const seen = { seen: z.int().min(1) };
// Whatever was no number comes as null, and is refused with a word beside its field
const rules = { auto: z.boolean(), drift_at: z.number().nullable(), every_days: z.number().nullable() };

/** What to expect, whether the live version still fits, and whether contact works (FR-96 to FR-98, FR-143 to FR-146). */
export const watching: Record<string, Route<unknown>> = {
  'GET /forecast': route('read', z.strictObject(goal), ({ watching }, place, form) =>
    watching.forecast(inside(place), form.goal),
  ),
  'GET /impact': route(
    'read',
    z.strictObject({ ...goal, page: z.coerce.number().int().min(0).max(1_000_000).default(0) }),
    ({ watching }, place, form) => watching.impact(inside(place), form),
  ),
  'GET /monitor': route('read', z.strictObject(goal), async ({ watching, auth }, place, form) => {
    const page = await watching.monitor(inside(place), form.goal);
    return { ...page, rules: (await known(auth, place, [page.rules.person]))(page.rules) };
  }),
  'POST /monitor/check': route('build', z.strictObject(goal), async ({ watching }, place, form) => {
    await watching.check(inside(place), form);
    return { started: true };
  }),
  'POST /monitor/rules': route('config', z.strictObject({ ...goal, ...seen, ...rules }), ({ watching }, place, form) =>
    watching.saveRules(inside(place), form),
  ),
};
