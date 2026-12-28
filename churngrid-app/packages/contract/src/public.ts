import { z } from 'zod';
import { KEY_PERMISSIONS, type KeyPermission } from './keys.ts';
import { Problem } from './problems.ts';

const NAME = 'Use the name in small letters with hyphens, or the ID.';
const GOAL = z
  .string()
  .max(120, NAME)
  .regex(/^[\p{L}\p{N}_-]+$/u, NAME)
  .describe('The question: its name in small letters with hyphens, or its ID');
const FEW = 'Enter a whole number from 1 to 200.';
const CURSOR = {
  limit: z.coerce.number(FEW).int(FEW).min(1, FEW).max(200, FEW).default(50).describe('How many at once'),
  cursor: z.string().max(200).optional().describe('The next_cursor of the answer before'),
};
const next = z.string().nullable().describe('Ask again with this as cursor. Null when there is no more');
const day = z.iso.date();
const amount = z.strictObject({ amount: z.number(), currency: z.literal('GBP') });
const RUN = 'run_01JG0V7Q5M8X2B4D6F8H0K2M4P';
const REASONS = [
  { fact: 'to_renewal', label: 'Months to renewal', value: 1.7, points: 14.2 },
  { fact: 'column:satisfaction', label: 'Satisfaction', value: 2, points: 6.31 },
];
const reasons = z.array(
  z.strictObject({
    fact: z.string(),
    label: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()]).nullable().describe('Null when it is not known'),
    points: z.number().describe('How far it moved the chance, in points out of 100'),
  }),
);
const band = z.enum(['high', 'medium', 'low']);

/** One thing that other systems can ask for. What is answered, described and shown comes from here (FR-124). */
export interface PublicCall {
  /** What the names in braces in its path stand for. */
  path?: z.ZodObject;
  query?: z.ZodObject;
  /** What the path is called with in the Guide. */
  sample?: Readonly<Record<string, string>>;
  does: string;
  /** What the key must be allowed to do. Null for any key. */
  needs: KeyPermission | null;
  answer: z.ZodType<object>;
  /** Made up. */
  example: object;
}
/** Everything under `/v1` (13.1 in the plan). Later versions only add fields (FR-123). */
export const PUBLIC_CALLS = {
  'GET /key': {
    does: 'What this key can do, and when it ends',
    needs: null,
    answer: z.strictObject({
      id: z.string(),
      name: z.string(),
      workspace: z.strictObject({ id: z.string(), name: z.string() }).describe('The only one that this key works in'),
      permissions: z.array(z.enum(Object.keys(KEY_PERMISSIONS) as [KeyPermission])),
      expires_at: z.iso.datetime().describe('After this it is refused'),
    }),
    example: {
      id: 'key_01JG0V7Q5M8X2B4D6F8H0K2M4P',
      name: 'CRM nightly job',
      workspace: { id: 'ws_01JG0V7Q5M8X2B4D6F8H0K2M4P', name: 'UK clients' },
      permissions: ['scores:write', 'scores:read'],
      expires_at: '2027-03-28T09:30:00.000Z',
    },
  },
  'GET /goals/{goal}/runs': {
    does: 'Scoring runs, newest first',
    needs: 'scores:read',
    path: z.strictObject({ goal: GOAL }),
    query: z.strictObject(CURSOR),
    sample: { goal: 'clients-who-may-leave' },
    answer: z.strictObject({
      runs: z.array(
        z.strictObject({
          run_id: z.string(),
          at: z.iso.datetime(),
          as_of: day.describe('The day that the facts were worked out for'),
          data_up_to: day.describe('When the main table was copied last'),
          model_version: z.int(),
          records: z.int(),
          high: z.int(),
          medium: z.int(),
          value_at_risk: amount.optional().describe('Left out when no amounts are known'),
        }),
      ),
      next_cursor: next,
    }),
    example: {
      runs: [
        {
          run_id: RUN,
          at: '2026-12-28T05:00:41.207Z',
          as_of: '2026-12-28',
          data_up_to: '2026-12-28',
          model_version: 2,
          records: 620,
          high: 31,
          medium: 74,
          value_at_risk: { amount: 184_250, currency: 'GBP' },
        },
      ],
      next_cursor: null,
    },
  },
  'GET /goals/{goal}/runs/{run}/scores': {
    does: 'All records in one scoring run, the highest value at risk first',
    needs: 'scores:read',
    path: z.strictObject({
      goal: GOAL,
      run: z
        .string()
        .regex(/^(latest|run_\w{26})$/, 'Use a run_id, or latest.')
        .describe('The run_id, or latest'),
    }),
    query: z.strictObject({
      became_high: z
        .enum(['true', 'false'], 'Use true or false.')
        .default('false')
        .describe('Only those who were not at high risk in the run before'),
      ...CURSOR,
    }),
    sample: { goal: 'clients-who-may-leave', run: 'latest' },
    answer: z.strictObject({
      run_id: z.string(),
      model_version: z.int(),
      scores: z.array(
        z.strictObject({
          record_id: z.string(),
          probability: z.number(),
          band: band.describe('As it was on the day of the run'),
          value_at_risk: amount.optional().describe('Left out when the amount is not known'),
          reasons: reasons.describe('The two that raised it most and the two that lowered it most'),
        }),
      ),
      next_cursor: next,
    }),
    example: {
      run_id: RUN,
      model_version: 2,
      scores: [
        {
          record_id: 'C-1002',
          probability: 0.4312,
          band: 'high',
          value_at_risk: { amount: 7503, currency: 'GBP' },
          reasons: REASONS,
        },
      ],
      next_cursor: `${RUN}_1`,
    },
  },
} as const satisfies Record<string, PublicCall>;
export type PublicCallName = keyof typeof PUBLIC_CALLS;
export type PublicAnswer<N extends PublicCallName> = z.infer<(typeof PUBLIC_CALLS)[N]['answer']>;
type Given<C, K extends string> = C extends Record<K, infer S extends z.ZodType> ? z.infer<S> : undefined;
export interface PublicAsked<N extends PublicCallName> {
  path: Given<(typeof PUBLIC_CALLS)[N], 'path'>;
  query: Given<(typeof PUBLIC_CALLS)[N], 'query'>;
}

/** In a minute, for one key (SEC-17). */
export const REQUESTS_A_MINUTE = 600;
/** What each status means and what to do about it. */
export const PUBLIC_REFUSALS: Readonly<Record<string, string>> = {
  401: 'The key is missing or wrong, or it was revoked or has ended.',
  403: 'The key does not have the permission that this needs, or may not be used from this address.',
  404: 'There is nothing at this address, or not in the workspace of this key.',
  413: 'Too much was sent at once.',
  422: 'Something in the request is wrong. “errors” names each field and what to do.',
  429: `More than ${REQUESTS_A_MINUTE} requests in a minute. Wait for as many seconds as the header Retry-After says.`,
  500: 'It was our fault, and nothing was changed. Try again in a minute.',
};

/** The same, for programs that read OpenAPI 3.1. `address` is where this installation is. */
export function openApi(address: string, calls: Readonly<Record<string, PublicCall>> = PUBLIC_CALLS) {
  const inOne = (schema: z.ZodType, io: 'input' | 'output' = 'output') => {
    const {
      $schema: _,
      $ref,
      $defs,
      ...rest
    } = z.toJSONSchema(schema, {
      io,
      reused: 'inline',
      // We send nothing else today. Whoever checks answers with this must still take what is added later (FR-123)
      override: ({ jsonSchema }) => {
        if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
      },
    });
    // A schema with an ID is given as a reference to itself
    return $ref ? { ...$defs?.[$ref.replace('#/$defs/', '')], id: undefined } : rest;
  };
  const named = (where: 'path' | 'query', all: z.ZodObject | undefined) =>
    Object.entries(all?.shape ?? {}).map(([name, schema]) => ({
      name,
      in: where,
      required: where === 'path',
      description: schema.description,
      schema: inOne(schema, 'input'),
    }));
  const paths: Record<string, Record<string, object>> = {};
  for (const [name, { does, needs, answer, example, ...given }] of Object.entries(calls)) {
    const [method = '', path = ''] = name.split(' ');
    paths[path] = {
      ...paths[path],
      [method.toLowerCase()]: {
        operationId: `${method.toLowerCase()}${path.replaceAll(/\W+(\w?)/g, (_, next: string) => next.toUpperCase())}`,
        summary: does,
        description: needs ? `The key needs “${needs}”.` : 'Any key may ask.',
        parameters: [...named('path', given.path), ...named('query', given.query)],
        responses: {
          200: { description: does, content: { 'application/json': { schema: inOne(answer), example } } },
          ...Object.fromEntries(
            Object.keys(PUBLIC_REFUSALS).map((status) => [status, { $ref: `#/components/responses/${status}` }]),
          ),
        },
      },
    };
  }
  const wait = { description: 'Seconds', schema: { type: 'integer' } };
  return {
    openapi: '3.1.0',
    info: { title: 'ChurnGrid', version: '1', description: 'Later versions of /v1 only add fields.' },
    servers: [{ url: `${address}/v1` }],
    security: [{ key: [] }],
    paths,
    components: {
      securitySchemes: { key: { type: 'http', scheme: 'bearer', description: 'An API key. It begins with cg_.' } },
      schemas: { Problem: inOne(Problem) },
      responses: Object.fromEntries(
        Object.entries(PUBLIC_REFUSALS).map(([status, description]) => [
          status,
          {
            description,
            ...(status === '429' ? { headers: { 'Retry-After': wait } } : {}),
            content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
          },
        ]),
      ),
    },
  };
}

/**
 * Code that makes one call, for the Guide. A test runs all of these as they are. The key is in `CHURNGRID_KEY`. A
 * refusal ends each of them as a failure and shows its reason, or a nightly job would seem to have worked.
 */
export const samplesOf = (address: string, name: PublicCallName) => {
  const { sample }: PublicCall = PUBLIC_CALLS[name];
  const path = name.split(' ')[1]?.replace(/\{(\w+)\}/g, (_, part: string) => sample?.[part] ?? '');
  const url = `${address}/v1${path}`;
  return {
    curl: `curl --fail-with-body --max-time 10 "${url}" \\
  -H "Authorization: Bearer $CHURNGRID_KEY"
`,
    python: `import json, os, sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

request = Request(
    "${url}",
    headers={"Authorization": "Bearer " + os.environ["CHURNGRID_KEY"]},
)
try:
    with urlopen(request, timeout=10) as answer:
        print(json.dumps(json.load(answer), indent=2))
except HTTPError as refused:
    sys.exit(json.load(refused)["detail"])
`,
    js: `const answer = await fetch("${url}", {
  headers: { Authorization: \`Bearer \${process.env.CHURNGRID_KEY}\` },
  signal: AbortSignal.timeout(10_000),
});
if (!answer.ok) throw new Error((await answer.json()).detail);
console.log(JSON.stringify(await answer.json(), null, 2));
`,
  };
};
