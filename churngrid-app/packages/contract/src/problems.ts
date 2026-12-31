import { z } from 'zod';

/** Every error has this shape (RFC 9457). */
export const Problem = z
  .strictObject({
    type: z.url(),
    title: z.string().min(1),
    status: z.int().min(400).max(599),
    detail: z.string().min(1),
    errors: z.array(z.strictObject({ field: z.string(), message: z.string().min(1) })).optional(),
  })
  .meta({ id: 'Problem' });
export type Problem = z.infer<typeof Problem>;

export const PROBLEMS = {
  'bad-key': { status: 401, title: 'The key was not accepted' },
  'sign-in-refused': { status: 401, title: 'You are not signed in' },
  'confirm-it-is-you': { status: 403, title: 'Confirm that it is you' },
  'not-allowed': { status: 403, title: 'This is not allowed' },
  'not-found': { status: 404, title: 'Nothing here' },
  'no-live-version': { status: 409, title: 'No version is ready to answer' },
  'key-reused': { status: 409, title: 'This Idempotency-Key was used for another request' },
  'link-not-valid': { status: 410, title: 'This link no longer works' },
  'the-form-has-problems': { status: 422, title: 'Something needs changing' },
  'the-record-has-problems': { status: 422, title: 'The record has problems' },
  'too-many-requests': { status: 429, title: 'Too many requests' },
  unexpected: { status: 500, title: 'Something went wrong' },
} as const satisfies Record<string, { status: number; title: string }>;
export type ProblemKind = keyof typeof PROBLEMS;

/** Thrown by whatever does the work, for the person who asked. The API turns it into a `Problem`. */
export class Fault extends Error {
  override readonly name = 'Fault';
  readonly kind: ProblemKind;
  readonly errors: { field: string; message: string }[];
  /** Seconds to wait before trying again. */
  readonly wait: number | undefined;
  constructor(
    kind: ProblemKind,
    message: string,
    more: { errors?: { field: string; message: string }[]; wait?: number } = {},
  ) {
    super(message);
    this.kind = kind;
    this.errors = more.errors ?? [];
    this.wait = more.wait;
  }
}

export const problem = (kind: ProblemKind, detail: string, errors?: { field: string; message: string }[]): Problem => ({
  type: `https://docs.churngrid.example/problems/${kind}`,
  title: PROBLEMS[kind].title,
  status: PROBLEMS[kind].status,
  detail,
  ...(errors ? { errors } : {}),
});
