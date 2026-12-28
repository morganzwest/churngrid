import { z } from 'zod';
import { idOf } from './ids.ts';

/**
 * The messages that cross between the app and an engine. Any engine that speaks them and passes the
 * conformance tests can be used.
 */
export const CONTRACT_VERSION = 1;

/** A day with no time, such as 2026-12-26. */
export const Day = z.iso.date();
export const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
/** A cell or a fact. Unknown is always null, never an empty string, a zero or a missing field. */
export const Value = z.union([z.number(), z.string(), z.boolean(), z.null()]);
export type Value = z.infer<typeof Value>;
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

/** Lets one service do one job for one workspace, for a few minutes. Signed by the app, and checked by the service. */
export const JobClaims = z
  .strictObject({
    for: z.enum(['engine', 'reader']),
    job: idOf('job'),
    org: idOf('organisation'),
    workspace: idOf('workspace'),
    kind: z.enum(['read', 'prepare', 'train', 'score', 'watch']),
    expires: z.int().positive(),
  })
  .meta({ id: 'JobClaims' });
export type JobClaims = z.infer<typeof JobClaims>;

/** Lets one job open connections to one address outside, and no other (SEC-20). */
export const PassageClaims = z
  .strictObject({
    for: z.literal('guard'),
    // Nobody's, when the installation itself connects, such as to its own key service
    org: idOf('organisation').nullable(),
    job: idOf('job').nullable(),
    // `names` opens nothing. It lets the guard look up the text records of one name
    use: z.enum(['web', 'database', 'storage', 'mail', 'names']),
    host: z.string().min(1).max(253),
    port: z.int().min(1).max(65_535),
    expires: z.int().positive(),
  })
  .meta({ id: 'PassageClaims' });
export type PassageClaims = z.infer<typeof PassageClaims>;

/** A file that a service may read, or write once, for a few minutes. `key` opens this file and nothing else. */
export const FilePass = z
  .strictObject({
    url: z.url().max(4000),
    key: z.base64().length(44),
    // Only when reading
    size: z.int().min(0).optional(),
    // Only when writing: how an encrypted file starts, and what to send with it
    start: z.base64().length(56).optional(),
    headers: z.record(z.string(), z.string()),
  })
  .meta({ id: 'FilePass' });
export type FilePass = z.infer<typeof FilePass>;

/** What a service says while it works, one JSON object on each line. The last is always `done` or `failed`. */
export const JobEvent = z
  .strictObject({
    type: z.enum(['alive', 'progress', 'done', 'failed']),
    percent: z.int().min(0).max(100).optional(),
    result: z.json().optional(),
    // In words for the person who asked. Never quotes a row
    problem: z.string().min(1).max(500).optional(),
    // Whether trying again could help
    again: z.boolean().optional(),
  })
  .meta({ id: 'JobEvent' });
export type JobEvent = z.infer<typeof JobEvent>;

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
