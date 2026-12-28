import { type ActionsPage, SHOWN } from '@churngrid/actions';
import { ACTION_KINDS, ACTION_OUTCOMES } from '@churngrid/contract';
import { z } from 'zod';
import { inside, type Route, route, text } from './route.ts';

const day = z.iso.date('Enter a date.').refine((d) => d >= '2000-01-01' && d < '2100-01-01', 'Enter a date.');
const plan = { kind: z.enum(ACTION_KINDS), due: day, note: z.string().trim().max(500).default('') };
/** Which one, and how often it had been changed when somebody saw it. */
const action = { action: text, changes: z.number().int().min(0) };

/** What somebody does about a score, and what came of it (FR-93, FR-94). */
export const actions: Record<string, Route<unknown>> = {
  'GET /actions': route(
    'read',
    z.strictObject({
      goal: text.optional(),
      show: z.enum(SHOWN).default('open'),
      mine: z.stringbool().default(false),
      record: z.string().min(1).max(200).optional(),
      page: z.coerce.number().int().min(0).max(1_000_000).default(0),
    }),
    async ({ actions, auth }, place, form) => {
      const { people, ...page } = await actions.list(inside(place), form);
      const names = await auth.trail.names(place, [...new Set([...people, ...page.actions.map((a) => a.person)])]);
      const nameOf = (id: string) => names[id] ?? 'No longer known';
      return {
        ...page,
        actions: page.actions.map((a: ActionsPage['actions'][number]) => ({
          ...a,
          person: { id: a.person, name: nameOf(a.person) },
        })),
        people: people.map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name, 'en-GB')),
      };
    },
  ),
  'POST /actions': route(
    'act',
    z.strictObject({
      goal: text,
      records: z.array(z.string().min(1).max(200)).min(1).max(200),
      owner: text.nullable(),
      ...plan,
    }),
    async ({ actions, auth }, place, form) => {
      // Only when the names decide who does it
      const team = form.owner === null ? (await auth.organisations.team(place)).members : [];
      return actions.create(inside(place), form, Object.fromEntries(team.map((m) => [m.id, m.name])));
    },
  ),
  'POST /actions/change': route(
    'act',
    z.strictObject({ ...action, owner: text, ...plan }),
    async ({ actions }, place, form) => {
      await actions.change(inside(place), form);
      return { changed: true };
    },
  ),
  'POST /actions/start': route('act', z.strictObject(action), async ({ actions }, place, form) => {
    await actions.start(inside(place), form);
    return { started: true };
  }),
  'POST /actions/finish': route(
    'act',
    z.strictObject({ ...action, outcome: z.enum(ACTION_OUTCOMES), on: day }),
    async ({ actions }, place, form) => {
      await actions.finish(inside(place), form);
      return { finished: true };
    },
  ),
  'POST /actions/reopen': route('act', z.strictObject(action), async ({ actions }, place, form) => {
    await actions.reopen(inside(place), form);
    return { opened: true };
  }),
  'POST /actions/remove': route('act', z.strictObject(action), async ({ actions }, place, form) => {
    await actions.remove(inside(place), form);
    return { removed: true };
  }),
};
