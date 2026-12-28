import type { Auth, Place } from '@churngrid/auth';
import { Change } from '@churngrid/maps';
import { z } from 'zod';
import { inside, type Route, route, text } from './route.ts';

const goal = { goal: text };
/** When the draft that the person saw was changed last, for whatever saves or replaces the whole of it. */
const seen = {
  seen: z.iso
    .datetime()
    .nullable()
    .transform((at) => (at === null ? null : new Date(at))),
};
/** The first question, when none is named. */
const some = { goal: text.optional() };
const count = z.coerce.number().int().min(1);
const name = z.string().min(1).max(300);
/** The IDs and the column of names that a decision is about, as the page of names gave it. */
const naming = { ...goal, table: text, about: z.string().regex(/^[0-9a-f]{64}$/) };
const done = (work: Promise<unknown>) => work.then(() => ({ saved: true }));

/** People are kept by their ID, and shown by their name. */
async function known(auth: Auth, place: Place, ids: (string | undefined)[]) {
  const names = await auth.trail.names(place, [...new Set(ids.filter((id) => id !== undefined))]);
  return <T extends { person: string }>(what: T): T => ({
    ...what,
    person: names[what.person] ?? (what.person === 'system' ? 'ChurnGrid' : 'No longer known'),
  });
}

/** What the columns mean, and which rows belong to which record (FR-49 to FR-53, FR-113 to FR-117). */
export const maps: Record<string, Route<unknown>> = {
  'GET /map': route('read', z.strictObject(some), async ({ auth, maps }, place, form) => {
    const page = await maps.page(inside(place), form.goal);
    const named = await known(auth, place, [page.version?.person, page.draft?.person]);
    return { ...page, version: page.version && named(page.version), draft: page.draft && named(page.draft) };
  }),
  'POST /map/suggest': route(
    'build',
    z.strictObject({ ...goal, ...seen, main: text.optional() }),
    ({ maps }, place, form) => done(maps.suggest(inside(place), form)),
  ),
  'POST /map/change': route('build', z.strictObject({ ...goal, change: Change }), ({ maps }, place, form) =>
    done(maps.change(inside(place), form)),
  ),
  'POST /map/join': route('build', z.strictObject({ ...goal, table: text }), ({ maps }, place, form) =>
    done(maps.join(inside(place), form)),
  ),
  'POST /map/count': route('build', z.strictObject(goal), ({ maps }, place, form) =>
    done(maps.count(inside(place), form)),
  ),
  'POST /map/discard': route('build', z.strictObject({ ...goal, ...seen }), ({ maps }, place, form) =>
    done(maps.discard(inside(place), form)),
  ),
  'POST /map/save': route(
    'build',
    z.strictObject({ ...goal, ...seen, note: z.string().max(2000) }),
    ({ maps }, place, form) => maps.save(inside(place), form),
  ),
  'GET /map/versions': route('read', z.strictObject(some), async ({ auth, maps }, place, form) => {
    const { versions } = await maps.versions(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      versions.map((v) => v.person),
    );
    return { versions: versions.map(named) };
  }),
  'GET /map/versions/one': route(
    'read',
    z.strictObject({ ...some, number: count, against: count.optional() }),
    async ({ auth, maps }, place, form) => {
      const version = await maps.version(inside(place), form);
      return (await known(auth, place, [version.person]))(version);
    },
  ),
  'POST /map/restore': route('build', z.strictObject({ ...goal, ...seen, number: count }), ({ maps }, place, form) =>
    maps.restore(inside(place), form),
  ),
  'GET /map/names/one': route(
    'read',
    z.strictObject({
      ...some,
      table: text,
      state: z.enum(['wait', 'yes', 'no']),
      page: z.coerce.number().int().min(0).max(100_000).default(0),
      search: z.string().max(200).optional(),
    }),
    async ({ auth, maps }, place, form) => {
      const page = await maps.names(inside(place), form);
      const named = await known(
        auth,
        place,
        page.names.map((n) => n.link?.person),
      );
      return { ...page, names: page.names.map((n) => ({ ...n, link: n.link && named(n.link) })) };
    },
  ),
  'GET /map/records': route(
    'read',
    z.strictObject({ ...some, search: z.string().max(200).default('') }),
    ({ maps }, place, form) => maps.records(inside(place), form),
  ),
  'POST /map/names': route(
    'build',
    z.strictObject({ ...naming, name, record: z.string().min(1).max(200).nullable() }),
    ({ maps }, place, form) => done(maps.decide(inside(place), form)),
  ),
  'POST /map/names/undo': route('build', z.strictObject({ ...naming, name }), ({ maps }, place, form) =>
    done(maps.undo(inside(place), form)),
  ),
  'POST /map/names/same': route('build', z.strictObject(naming), ({ maps }, place, form) =>
    maps.approveSame(inside(place), form),
  ),
};
