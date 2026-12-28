import { randomBytes } from 'node:crypto';
import { z } from 'zod';

/** IDs say what they are, sort by when they were made, and cannot be guessed. */
export const ID_PREFIX = {
  organisation: 'org',
  workspace: 'ws',
  user: 'usr',
  goal: 'goal',
  source: 'src',
  table: 'tbl',
  snapshot: 'snap',
  dataset: 'ds',
  modelVersion: 'mv',
  promotion: 'pro',
  run: 'run',
  action: 'act',
  score: 'scr',
  batch: 'bat',
  report: 'rep',
  recordRequest: 'prq',
  job: 'job',
  sealedValue: 'sv',
  upload: 'up',
  connection: 'cn',
  session: 'ses',
  signUp: 'sup',
  mail: 'mail',
  device: 'dev',
  passkey: 'pky',
  invitation: 'inv',
  apiKey: 'key',
  directoryToken: 'sct',
  directoryGroup: 'scg',
  webhook: 'wh',
  event: 'evt',
  notification: 'ntf',
  digestSend: 'dig',
} as const;
export type IdKind = keyof typeof ID_PREFIX;

// Crockford's alphabet leaves out I, L, O and U, so an ID read aloud is not misheard
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encode(value: bigint, length: number): string {
  let rest = value;
  let text = '';
  for (let i = 0; i < length; i++) {
    text = ALPHABET[Number(rest & 31n)] + text;
    rest >>= 5n;
  }
  return text;
}

export function newId(kind: IdKind, now = Date.now()): string {
  const random = BigInt(`0x${randomBytes(10).toString('hex')}`);
  return `${ID_PREFIX[kind]}_${encode(BigInt(now), 10)}${encode(random, 16)}`;
}

export const idOf = (kind: IdKind) => z.string().regex(new RegExp(`^${ID_PREFIX[kind]}_[0-9A-HJKMNP-TV-Z]{26}$`));
