import type { Place } from '@churngrid/auth';
import { LeaveOut, Method } from '@churngrid/contract';
import type { Change, Training } from '@churngrid/models';
import { z } from 'zod';
import { inside, known, nothing, type Route, route, type Services, text } from './route.ts';

const goal = { goal: text };
const done = (work: Promise<unknown>) => work.then(() => ({ done: true }));
/** Only whoever started it is told when it ends. */
const mine = (place: Place, training: Training | null) =>
  training && { ...training, mine: training.person === place.tenant.actor.id };

const number = { number: z.coerce.number().int().min(1) };
/** The version that was live when the person decided. */
const seen = { seen: z.int().min(1).nullable() };
/** People by their name, and whether it is the reader's own request. */
async function changesFor(auth: Services['auth'], place: Place, changes: Change[]) {
  const named = await known(
    auth,
    place,
    changes.flatMap((c) => [c.person, c.decided?.person]),
  );
  return changes.map((c) => ({
    ...named(c),
    decided: c.decided && named(c.decided),
    mine: c.person === place.tenant.actor.id,
  }));
}

/** Training, versions and going live (FR-64 to FR-76, FR-103 to FR-107). */
export const models: Record<string, Route<unknown>> = {
  'GET /train': route('read', z.strictObject(goal), async ({ auth, models }, place, form) => {
    const page = await models.page(inside(place), form.goal);
    const training = mine(place, page.training);
    const named = await known(auth, place, [training?.person, ...page.versions.map((v) => v.person)]);
    return { ...page, training: training && named(training), versions: page.versions.map(named) };
  }),
  // Checking takes a moment, so whoever looks at the page asks for it. It changes nothing
  'POST /train/check': route('read', z.strictObject(goal), ({ models }, place, form) =>
    done(models.check(inside(place), { ...form, again: false })),
  ),
  // One that failed may have kept the engine busy for a while
  'POST /train/check-again': route('build', z.strictObject(goal), ({ models }, place, form) =>
    done(models.check(inside(place), { ...form, again: true })),
  ),
  'POST /train/leave-out': route('build', z.strictObject({ ...goal, what: LeaveOut }), ({ models }, place, form) =>
    models.leaveOut(inside(place), form),
  ),
  'POST /train': route(
    'build',
    z.strictObject({ ...goal, methods: z.array(Method).max(3), note: z.string().max(2000) }),
    ({ models }, place, form) => done(models.train(inside(place), form)),
  ),
  'POST /train/cancel': route('build', z.strictObject({ training: text }), ({ models }, place, form) =>
    done(models.cancel(inside(place), form)),
  ),
  'GET /training': route('read', nothing, async ({ models }, place) => ({
    trainings: (await models.trainings(inside(place))).map((t) => mine(place, t)),
  })),
  'GET /versions': route('read', z.strictObject(goal), async ({ auth, models }, place, form) => {
    const { versions, changes, ...page } = await models.versions(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      versions.map((v) => v.person),
    );
    return { ...page, versions: versions.map(named), changes: await changesFor(auth, place, changes) };
  }),
  'GET /versions/one': route('read', z.strictObject({ ...goal, ...number }), async ({ auth, models }, place, form) => {
    const version = await models.version(inside(place), form);
    const named = await known(auth, place, [version.person]);
    return { ...named(version), changes: await changesFor(auth, place, version.changes) };
  }),
  'GET /versions/compare': route(
    'read',
    z.strictObject({ ...goal, first: number.number, second: number.number }),
    ({ comparing }, place, form) => comparing.page(inside(place), form),
  ),
  'POST /versions/compare': route(
    'build',
    z.strictObject({ ...goal, first: number.number, second: number.number }),
    ({ comparing }, place, form) => done(comparing.start(inside(place), form)),
  ),
  'POST /versions/compare/stop': route(
    'build',
    z.strictObject({ ...goal, first: number.number, second: number.number }),
    ({ comparing }, place, form) => done(comparing.stop(inside(place), form)),
  ),
  'GET /history': route('read', z.strictObject(goal), async ({ auth, history }, place, form) => {
    const { saved } = await history.all(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      saved.map((s) => s.person),
    );
    return { saved: saved.map(named) };
  }),
  'GET /history/lineage': route(
    'read',
    z.strictObject({ ...goal, run: text.optional(), number: number.number.optional() }),
    async ({ auth, history }, place, form) => {
      const { lineage, working } = await history.lineage(inside(place), form);
      if (!lineage) return { lineage, working };
      const { run, version, recipe, map, question } = lineage;
      const named = await known(
        auth,
        place,
        [run, version, recipe, map, question].map((s) => s?.person),
      );
      return {
        working,
        lineage: {
          ...lineage,
          run: run && named(run),
          version: named(version),
          recipe: named(recipe),
          map: named(map),
          question: named(question),
        },
      };
    },
  ),
  'POST /versions/live': route(
    'promote',
    z.strictObject({
      ...{ ...goal, ...number, ...seen, approval: z.boolean(), reason: z.string().max(2000) },
      untested: z.boolean().default(false),
    }),
    ({ goingLive }, place, form) => goingLive.put(inside(place), form),
  ),
  'POST /versions/approve': route(
    'promote',
    z.strictObject({ ...goal, ...number, ...seen }),
    ({ goingLive }, place, form) => done(goingLive.approve(inside(place), form)),
  ),
  'POST /versions/refuse': route(
    'promote',
    z.strictObject({ ...goal, ...number, reason: z.string().max(2000) }),
    ({ goingLive }, place, form) => done(goingLive.refuse(inside(place), form)),
  ),
  'POST /versions/withdraw': route('promote', z.strictObject({ ...goal, ...number }), ({ goingLive }, place, form) =>
    done(goingLive.withdraw(inside(place), form)),
  ),
  // Somebody who finds a computer unlocked cannot do away with the second person
  'POST /versions/approval': route(
    'config',
    z.strictObject({ on: z.boolean() }),
    ({ auth, goingLive }, place, form) => {
      if (!form.on) auth.recentlyProved(place.session);
      return done(goingLive.needApproval(inside(place), form));
    },
  ),
};
