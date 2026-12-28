import { z } from 'zod';
import { inside, type Route, route, text } from './route.ts';

/** The first question, when none is named. Without a column it is about whoever is there more than once. */
const which = { goal: text.optional(), column: text.optional(), map: z.coerce.number().int().min(1).optional() };

/** What is wrong with the data, and which fix would help most (FR-148). */
export const health: Record<string, Route<unknown>> = {
  'GET /health': route('read', z.strictObject({ goal: text.optional() }), ({ health }, place, form) =>
    health.page(inside(place), form.goal),
  ),
  'GET /health/list': route(
    'read',
    z.strictObject({ ...which, page: z.coerce.number().int().min(0).max(1_000_000).default(0) }),
    ({ health }, place, form) => health.concerned(inside(place), form),
  ),
  // Written down, because the names leave ChurnGrid with it
  'POST /health/copy': route('read', z.strictObject(which), ({ health }, place, form) =>
    health.copy(inside(place), form),
  ),
};
