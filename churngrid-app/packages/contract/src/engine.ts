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
    // What it is busy with, such as `Random forest: pass 2 of 3`. Never quotes a row either
    doing: z.string().min(1).max(200).optional(),
    result: z.json().optional(),
    // In words for the person who asked. Never quotes a row
    problem: z.string().min(1).max(500).optional(),
    // Whether trying again could help
    again: z.boolean().optional(),
    // A stored file is not the one that was made. It was not used, and people have to know (FR-79)
    altered: z.boolean().optional(),
  })
  .meta({ id: 'JobEvent' });
export type JobEvent = z.infer<typeof JobEvent>;
