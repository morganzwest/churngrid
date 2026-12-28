import { PURPOSES, type Purpose, SETUP } from '@churngrid/contract';
import { WHOLE } from '@churngrid/settings';
import { z } from 'zod';
import { inside, known, nothing, type Route, route, text } from './route.ts';

const goal = { goal: text };
const kind = { kind: z.enum(WHOLE) };
const count = z.coerce.number().int().min(1);
/** The version that the person saw. */
const seen = { seen: z.int().min(1) };
const whole = z.int().min(1).max(99);
/** The service says which of them is wrong, beside its field. */
const words = z.strictObject({
  name: text,
  noun: text,
  nouns: text,
  will: text,
  past: text,
  stay: text,
  horizon: z.number(),
  value_months: z.number().nullable(),
});
const done = (work: Promise<unknown>) => work.then(() => ({ saved: true }));

/** What a workspace asks, in its own words, with the lines between low, medium and high (FR-29 to FR-31). */
export const questions: Record<string, Route<unknown>> = {
  'GET /questions': route('read', nothing, ({ questions }, place) => questions.list(inside(place))),
  'POST /questions': route(
    'config',
    z.strictObject({ purpose: z.enum(Object.keys(PURPOSES) as [Purpose]) }),
    ({ questions }, place, form) => questions.add(inside(place), form),
  ),
  'GET /questions/one': route('read', z.strictObject(goal), ({ questions }, place, form) =>
    questions.page(inside(place), form.goal),
  ),
  'POST /questions/change': route(
    'config',
    z.strictObject({ ...goal, ...seen, question: words }),
    ({ questions }, place, form) => questions.change(inside(place), form),
  ),
  // In whole percents, as people set them
  'POST /questions/bands': route(
    'config',
    z.strictObject({ ...goal, ...seen, high: whole, medium: whole }),
    ({ questions }, place, { high, medium, ...form }) =>
      questions.setBands(inside(place), { ...form, high: high / 100, medium: medium / 100 }),
  ),
  'GET /questions/versions': route(
    'read',
    z.strictObject({ ...goal, ...kind }),
    async ({ auth, questions }, place, form) => {
      const { versions } = await questions.versions(inside(place), form);
      const named = await known(
        auth,
        place,
        versions.map((v) => v.person),
      );
      return { versions: versions.map(named) };
    },
  ),
  'GET /questions/versions/one': route(
    'read',
    z.strictObject({ ...goal, ...kind, number: count, against: count.optional() }),
    async ({ auth, questions }, place, form) => {
      const version = await questions.version(inside(place), form);
      return (await known(auth, place, [version.person]))(version);
    },
  ),
  'POST /questions/restore': route(
    'config',
    z.strictObject({ ...goal, ...kind, ...seen, number: count }),
    ({ questions }, place, form) => questions.restore(inside(place), form),
  ),
  'POST /questions/step': route(
    'build',
    z.strictObject({ ...goal, step: z.enum(SETUP) }),
    ({ questions }, place, form) => done(questions.step(inside(place), form)),
  ),
  'POST /questions/finish': route('build', z.strictObject(goal), ({ questions }, place, form) =>
    done(questions.finish(inside(place), form)),
  ),
};
