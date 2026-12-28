import { type RunRow, SORTS } from '@churngrid/scores';
import { z } from 'zod';
import { inside, known, type Route, route, text } from './route.ts';

/** The first question, when none is named. */
const some = { goal: text.optional() };
const page = { page: z.coerce.number().int().min(0).max(1_000_000).default(0) };
const record = { record: z.string().min(1).max(200) };
const run = z.strictObject({ run: text });

/** Scores of everyone, one client and scoring runs (FR-85 to FR-92, FR-111). */
export const scores: Record<string, Route<unknown>> = {
  'GET /overview': route('read', z.strictObject(some), ({ scores }, place, form) =>
    scores.overview(inside(place), form.goal),
  ),
  'GET /clients': route(
    'read',
    z.strictObject({
      ...some,
      ...page,
      search: z.string().max(200).default(''),
      band: z.enum(['high', 'medium', 'low']).optional(),
      owner: z.string().max(400).optional(),
      unowned: z.stringbool().default(false),
      sort: z.enum(SORTS).default('rank'),
      down: z.stringbool().default(false),
    }),
    ({ scores }, place, form) => scores.clients(inside(place), form),
  ),
  'GET /clients/one': route('read', z.strictObject({ ...some, ...record }), ({ scores }, place, form) =>
    scores.client(inside(place), form),
  ),
  'GET /clients/rows': route('read', z.strictObject({ ...some, ...record }), ({ scores }, place, form) =>
    scores.rows(inside(place), form),
  ),
  'GET /runs': route('read', z.strictObject({ ...some, ...page }), async ({ auth, scores }, place, form) => {
    const { runs, ...page } = await scores.runs(inside(place), form);
    const named = await known(auth, place, runs.map(person));
    return { ...page, runs: runs.map(named) };
  }),
  'GET /runs/one': route('read', run, async ({ auth, scores }, place, form) => {
    const { run, first } = await scores.run(inside(place), form);
    return { run: (await known(auth, place, [run.person]))(run), first };
  }),
  'POST /runs': route('promote', z.strictObject({ goal: text }), async ({ scores }, place, form) => {
    await scores.scoreEveryone(inside(place), form);
    return { started: true };
  }),
  'POST /runs/stop': route('promote', z.strictObject({ goal: text }), async ({ scores }, place, form) => {
    await scores.stop(inside(place), form);
    return { stopped: true };
  }),
  // Written down, because what is copied leaves ChurnGrid
  'POST /runs/copy': route('read', run, ({ scores }, place, form) => scores.copy(inside(place), form)),
};
const person = (run: RunRow) => run.person;
