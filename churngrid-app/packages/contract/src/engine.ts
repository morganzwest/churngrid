import { z } from 'zod';
import { idOf } from './ids.ts';

/**
 * The messages that cross between the app and an engine. Any engine that speaks them and passes the
 * conformance tests can be used. Nothing here says how an engine reaches its answer.
 */
export const CONTRACT_VERSION = 1;

/** A day with no time, such as 2026-12-26. */
export const Day = z.iso.date();
export const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
/** A cell or a fact. Unknown is always null, never an empty string, a zero or a missing field. */
export const Value = z.union([z.number(), z.string(), z.boolean(), z.null()]);
const Chance = z.number().min(0).max(1);

export const EngineAbout = z
  .strictObject({
    contract: z.int().min(1),
    name: z.string().min(1).max(60),
    version: z.string().min(1).max(60),
    // What this engine can do beyond giving a score. The app hides or explains what is missing.
    can: z.array(z.enum(['windows', 'forecast', 'compare_methods', 'impact', 'drift'])),
  })
  .meta({ id: 'EngineAbout' });
export type EngineAbout = z.infer<typeof EngineAbout>;

export const JobClaims = z
  .strictObject({
    job: idOf('job'),
    org: idOf('organisation'),
    workspace: idOf('workspace'),
    kind: z.enum(['read', 'train', 'score', 'drift']),
    expires: z.int().positive(),
  })
  .meta({ id: 'JobClaims' });
export type JobClaims = z.infer<typeof JobClaims>;

export const Row = z.record(z.string(), Value);
export const ScoreRequest = z
  .strictObject({
    bundle: z.strictObject({ key: z.string().min(1).max(500), fingerprint: Fingerprint }),
    record_id: z.string().min(1).max(200),
    as_of: Day,
    record: Row,
    related: z.record(z.string(), z.array(Row).max(10_000)),
  })
  .meta({ id: 'ScoreRequest' });
export type ScoreRequest = z.infer<typeof ScoreRequest>;

export const Reason = z
  .strictObject({
    fact: z.string().min(1).max(200),
    label: z.string().min(1).max(200),
    value: Value,
    // Points out of 100. With `average`, all of them add up to the chance
    points: z.number().min(-100).max(100),
  })
  .meta({ id: 'Reason' });
export const Warning = z
  .strictObject({ field: z.string().nullable(), message: z.string().min(1).max(500) })
  .meta({ id: 'Warning' });

const windows = z.strictObject({
  '30': Chance.optional(),
  '60': Chance.optional(),
  '90': Chance.optional(),
  '180': Chance.optional(),
});
export const ScoreResult = z
  .strictObject({
    record_id: z.string().min(1).max(200),
    probability: Chance,
    average: Chance,
    chances: windows.meta({ id: 'Chances' }).optional(),
    reasons: z.array(Reason).max(2_000),
    warnings: z.array(Warning).max(200),
  })
  .meta({ id: 'ScoreResult' });
export type ScoreResult = z.infer<typeof ScoreResult>;
