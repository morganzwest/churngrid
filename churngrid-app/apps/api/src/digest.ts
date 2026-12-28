import { DAYS, DIGEST_BANDS, type DigestSettings, LISTED, TIMES } from '@churngrid/contract';
import { z } from 'zod';
import { inside, type Route, route, text } from './route.ts';

const done = { saved: true };
const whose = z.strictObject({ goal: text, manager: text });

/** The weekly digest (FR-149, FR-159). */
export const digest: Record<string, Route<unknown>> = {
  'GET /digest': route('read', z.strictObject({ goal: text.optional() }), ({ digests }, place, form) =>
    digests.page(inside(place), form.goal),
  ),
  'GET /digest/preview': route('read', whose, ({ digests }, place, form) => digests.preview(inside(place), form)),
  'POST /digest': route(
    'config',
    z.strictObject({
      goal: text,
      on: z.boolean().optional(),
      day: z.enum(DAYS).optional(),
      time: z.enum(TIMES).optional(),
      many: z.union(LISTED.map((n) => z.literal(n))).optional(),
      band: z.enum(Object.keys(DIGEST_BANDS) as [DigestSettings['band']]).optional(),
      skip: z.boolean().optional(),
      names: z.boolean().optional(),
    }),
    async ({ digests }, place, form) => {
      await digests.set(inside(place), form);
      return done;
    },
  ),
  'POST /digest/people': route(
    'config',
    z.strictObject({ goal: text, manager: text, person: text.nullable() }),
    async ({ digests }, place, form) => {
      await digests.choose(inside(place), form);
      return done;
    },
  ),
  'POST /digest/test': route('config', whose, async ({ digests }, place, form) => {
    await digests.test(inside(place), form);
    return done;
  }),
};
