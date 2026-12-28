import { Readable } from 'node:stream';
import { Fault, Related, Row, Value } from '@churngrid/contract';
import { type RunRow, SORTS, type TimelineEvent } from '@churngrid/scores';
import type { Workspace } from '@churngrid/sources';
import { z } from 'zod';
import { PerMinute, waiting } from './answers.ts';
import { inside, known, type Route, route, text } from './route.ts';

/** The first question, when none is named. */
const some = { goal: text.optional() };
const page = { page: z.coerce.number().int().min(0).max(1_000_000).default(0) };
const record = { record: z.string().min(1).max(200) };
const run = z.strictObject({ run: text });
const file = z.strictObject({ file: text });
const Sent = z.strictObject({ record: Row, related: Related.default({}) });
/** Each score takes one of a few places at the engine, and a slider asks for many. */
const MOST = 300;
const asking = new PerMinute(MOST);
const slowly = <T>(who: Workspace, score: (who: Workspace) => T): T => {
  const wait = asking.over(who.actor.id);
  if (!wait) return score(who);
  throw new Fault('too-many-requests', `At most ${MOST} scores a minute. ${waiting(wait)}`, { wait });
};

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
  'GET /clients/timeline': route(
    'read',
    z.strictObject({ ...some, ...record }),
    async ({ auth, scores }, place, form) => {
      const found = await scores.timeline(inside(place), form);
      const all = [...found.past, ...found.coming].flatMap((e) => (e.kind === 'action' ? [e.person] : []));
      const named = await known(auth, place, all);
      const say = (events: TimelineEvent[]) => events.map((e) => (e.kind === 'action' ? named(e) : e));
      return { ...found, past: say(found.past), coming: say(found.coming) };
    },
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
  // Who asked is in `person`, as with the runs
  'GET /score': route('read', z.strictObject(some), async ({ auth, single }, place, form) => {
    const { recent, ...page } = await single.page(inside(place), form.goal);
    const named = await known(
      auth,
      place,
      recent.map((r) => r.person),
    );
    return { ...page, recent: recent.map(named) };
  }),
  'GET /score/find': route(
    'read',
    z.strictObject({ ...some, search: z.string().max(200).default('') }),
    ({ single }, place, form) => single.find(inside(place), form),
  ),
  'POST /score': route(
    'act',
    z.union([z.strictObject({ ...some, id: record.record }), z.strictObject({ ...some, sent: Sent })]),
    ({ single }, place, form) => slowly(inside(place), (who) => single.score(who, form)),
  ),
  // Whoever may see a client may also see what moves its score. Nothing is kept of it (FR-84)
  'POST /score/what-if': route(
    'read',
    z.strictObject({
      ...some,
      id: record.record,
      move: z.array(z.strictObject({ fact: z.string().min(1).max(200), value: Value })).max(100),
    }),
    ({ single }, place, form) => slowly(inside(place), (who) => single.score(who, form)),
  ),
  // Records in a file that are in no source (FR-91)
  'GET /score/files': route('read', z.strictObject(some), async ({ auth, batches }, place, form) => {
    const { files, ...page } = await batches.list(inside(place), form);
    const named = await known(
      auth,
      place,
      files.map((f) => f.person),
    );
    return { ...page, files: files.map(named) };
  }),
  'GET /score/files/one': route('read', file, async ({ auth, batches }, place, form) => {
    const page = await batches.one(inside(place), form.file);
    return (await known(auth, place, [page.person]))(page);
  }),
  'POST /score/files': route('build', z.strictObject({ goal: text, upload: text }), ({ batches }, place, form) =>
    batches.file(inside(place), form),
  ),
  'POST /score/files/copy': route('read', file, async ({ batches }, place, form) => {
    const csv = Readable.from(await batches.copy(inside(place), form.file));
    return new Response(Readable.toWeb(csv) as ReadableStream, { headers: { 'content-type': 'text/csv' } });
  }),
  'POST /score/files/remove': route('build', file, async ({ batches }, place, form) => {
    await batches.remove(inside(place), form.file);
    return { removed: true };
  }),
  // Written down, because what is copied leaves ChurnGrid
  'POST /runs/copy': route('read', run, ({ scores }, place, form) => scores.copy(inside(place), form)),
};
const person = (run: RunRow) => run.person;
