import { Fault } from '@churngrid/contract';
import { Change, NewQuestion } from '@churngrid/recipes';
import { z } from 'zod';
import { PerMinute } from './answers.ts';
import { inside, known, type Route, route, seen, text } from './route.ts';

const goal = { goal: text };
/** The first question, when none is named. */
const some = { goal: text.optional() };
const count = z.coerce.number().int().min(1);
const done = (work: Promise<unknown>) => work.then(() => ({ saved: true }));

/** Each reads a whole column, and sends a few notes. */
const tries = new PerMinute(10);
/** How raw tables become facts (FR-54 to FR-56, FR-102). */
export const recipes: Record<string, Route<unknown>> = {
  'GET /recipe': route('read', z.strictObject(some), async ({ auth, recipes }, place, form) => {
    const page = await recipes.page(inside(place), form.goal);
    const named = await known(auth, place, [page.version?.person, page.draft?.person]);
    return { ...page, version: page.version && named(page.version), draft: page.draft && named(page.draft) };
  }),
  // Working it out takes a moment, so it is asked for again until it is there. It changes nothing
  'POST /recipe/look': route(
    'read',
    z.strictObject({ ...goal, step: text.nullable(), again: z.boolean() }),
    ({ recipes }, place, form) => recipes.look(inside(place), form),
  ),
  'POST /recipe/update': route('build', z.strictObject(goal), ({ recipes }, place, form) =>
    done(recipes.update(inside(place), form)),
  ),
  'POST /recipe/change': route('build', z.strictObject({ ...goal, change: Change }), ({ recipes }, place, form) =>
    done(recipes.change(inside(place), form)),
  ),
  'POST /recipe/try': route('build', z.strictObject({ ...goal, question: NewQuestion }), ({ recipes }, place, form) => {
    const wait = tries.over(place.tenant.orgId);
    if (wait)
      throw new Fault('too-many-requests', `Many questions were tried just now. Wait ${wait} seconds and try again.`, {
        wait,
      });
    return recipes.try(inside(place), form);
  }),
  'POST /recipe/discard': route('build', z.strictObject({ ...goal, ...seen }), ({ recipes }, place, form) =>
    done(recipes.discard(inside(place), form)),
  ),
  'POST /recipe/save': route(
    'build',
    z.strictObject({ ...goal, ...seen, note: z.string().max(2000) }),
    ({ recipes }, place, form) => recipes.save(inside(place), form),
  ),
  'GET /recipe/versions': route('read', z.strictObject(some), async ({ auth, recipes }, place, form) => {
    const { versions } = await recipes.versions(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      versions.map((v) => v.person),
    );
    return { versions: versions.map(named) };
  }),
  'GET /recipe/versions/one': route(
    'read',
    z.strictObject({ ...some, number: count, against: count.optional() }),
    async ({ auth, recipes }, place, form) => {
      const version = await recipes.version(inside(place), form);
      return (await known(auth, place, [version.person]))(version);
    },
  ),
  'POST /recipe/restore': route(
    'build',
    z.strictObject({ ...goal, ...seen, number: count }),
    ({ recipes }, place, form) => recipes.restore(inside(place), form),
  ),
};
