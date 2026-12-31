import { z } from 'zod';
import { Value } from './engine.ts';
import { KEY_PERMISSIONS, type KeyPermission } from './keys.ts';
import { Method, Quality } from './model.ts';
import { Problem } from './problems.ts';
import { Related, Row, SentRecord, unkept } from './sent.ts';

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
    value: Value.describe('Null when it is not known'),
    points: z.number().describe('How far it moved the chance, in points out of 100'),
  }),
);
const band = z.enum(['high', 'medium', 'low']);
const RECORD = z
  .string('Send the ID as text.')
  .min(1, 'Enter an ID.')
  .max(200, 'An ID has at most 200 characters.')
  // The database takes neither
  .refine((id) => !unkept(id), 'This ID holds a character that cannot be kept. Leave it out.');
const tested = z
  .boolean()
  .describe('False when too few records were in the test of this version to say how good its scores are');
const said = z.array(z.strictObject({ field: z.string().nullable(), message: z.string() }));
/** One score, whoever asks and however. */
const score = z.strictObject({
  score_id: z.string().nullable().describe('Null when it comes from a scoring run'),
  run_id: z.string().nullable().describe('The scoring run it comes from. Null when it was asked for by itself'),
  record_id: z.string().nullable().describe('Null for a record that was sent without an ID'),
  at: z.iso.datetime(),
  model_version: z.int(),
  model_tested: tested,
  recipe_version: z.int(),
  data_up_to: day,
  probability: z.number(),
  band: band.describe('As it was when it was scored'),
  chances: z
    .partialRecord(z.enum(['30', '60', '90', '180']), z.number())
    .optional()
    .describe('The chance within so many days. Left out when the version learned none'),
  starting_point: z.number().describe('The chance of a record with nothing unusual about it'),
  value_at_risk: amount.optional().describe('Left out when the amount is not known'),
  reasons: reasons.describe(
    'The strongest first. All of them and starting_point add up to probability, but for rounding',
  ),
  warnings: said,
  took_ms: z.int().optional().describe('Left out when it comes from a scoring run'),
});
const SCORE = {
  score_id: 'scr_01JG0V7Q5M8X2B4D6F8H0K2M4P',
  run_id: null,
  record_id: 'C-1002',
  at: '2026-12-28T09:12:03.518Z',
  model_version: 2,
  model_tested: true,
  recipe_version: 2,
  data_up_to: '2026-12-28',
  probability: 0.4312,
  band: 'high',
  chances: { 30: 0.0871, 60: 0.2436, 90: 0.4312 },
  starting_point: 0.0567,
  value_at_risk: { amount: 7503, currency: 'GBP' },
  reasons: REASONS,
  warnings: [],
  took_ms: 26,
};
const { took_ms: _, ...OF_RUN } = { ...SCORE, score_id: null, run_id: RUN };
const HOW_MANY = {
  reasons: z
    .enum(['top', 'all'], 'Use top or all.')
    .default('top')
    .describe('The five strongest reasons, or every one'),
};

const batch = {
  batch_id: z.string(),
  status: z
    .enum(['waiting', 'running', 'done', 'failed'])
    .describe('Ask again every few seconds until it is done or failed'),
  at: z.iso.datetime(),
  delete_at: z.iso.datetime().describe('When the records and their scores are deleted'),
  records: z.int().describe('How many were sent'),
  model_version: z.int().optional().describe('Left out until it is done, as are the next three'),
  model_tested: tested.optional(),
  scored: z.int().optional().describe('The others have problems, and each says which'),
  high: z.int().optional().describe('How many are at high risk'),
  problem: z.string().optional().describe('Why it failed'),
};
const BATCH = {
  batch_id: 'bat_01JG0V7Q5M8X2B4D6F8H0K2M4P',
  status: 'waiting',
  at: '2026-12-28T09:12:03.518Z',
  delete_at: '2027-01-04T09:12:03.518Z',
  records: 2,
};

/** One thing that other systems can ask for. What is answered, described and shown comes from here (FR-124). */
export interface PublicCall {
  /** What the names in braces in its path stand for. */
  path?: z.ZodObject;
  query?: z.ZodObject;
  /** What is sent with it, as JSON. */
  body?: z.ZodType<object>;
  /** Or a line of JSON for each of many, and what one of them is. The answer is then 202, because the work goes on. */
  lines?: z.ZodType<object>;
  /** The same request can be sent again with its Idempotency-Key, and does nothing twice (FR-121). */
  retry?: true;
  /** What is sent in the Guide. A list goes as lines. */
  send?: object;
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
      workspace: { id: 'ws_01JG0V7Q5M8X2B4D6F8H0K2M4P', name: 'UK and Ireland' },
      permissions: ['scores:write', 'scores:read'],
      expires_at: '2027-03-28T09:30:00.000Z',
    },
  },
  'POST /goals/{goal}/scores': {
    does: 'Score one record now, with the reasons',
    needs: 'scores:write',
    path: z.strictObject({ goal: GOAL }),
    query: z.strictObject(HOW_MANY),
    body: z
      .strictObject({
        record_id: RECORD.optional().describe('One that is known, scored with everything known about it'),
        record: Row.optional().describe('Or one that you send, by the names of its columns'),
        related: Related.optional().describe(
          'Rows about the record you send, by the name of their table. A table that is left out has none, or is unknown if it has no dates or is matched by name. Send null for one when you cannot tell',
        ),
      })
      .refine((b) => (b.record_id === undefined) !== (b.record === undefined), {
        path: ['record_id'],
        error: 'Send either record_id or record.',
      })
      .refine((b) => b.record !== undefined || b.related === undefined, {
        path: ['related'],
        error: 'This goes with record, and not with record_id.',
      }),
    retry: true,
    send: { record_id: 'C-1002' },
    sample: { goal: 'clients-who-may-leave' },
    answer: score,
    example: SCORE,
  },
  'GET /goals/{goal}/scores/{record_id}': {
    does: 'The latest score of one record, from a scoring run or by itself',
    needs: 'scores:read',
    path: z.strictObject({ goal: GOAL, record_id: RECORD.describe('The ID of the record, encoded for an address') }),
    query: z.strictObject(HOW_MANY),
    sample: { goal: 'clients-who-may-leave', record_id: 'C-1002' },
    answer: score,
    example: OF_RUN,
  },
  'POST /goals/{goal}/batches': {
    does: 'Score up to 100,000 records that you send, in the background',
    needs: 'scores:write',
    path: z.strictObject({ goal: GOAL }),
    lines: SentRecord,
    retry: true,
    send: [
      { record: { 'Record ID': 'NEW-1', 'Monthly Fee': 480 } },
      { record: { 'Record ID': 'NEW-2', 'Monthly Fee': 'about 1450' } },
    ],
    sample: { goal: 'clients-who-may-leave' },
    answer: z.strictObject(batch),
    example: BATCH,
  },
  'GET /goals/{goal}/batches/{batch}': {
    does: 'How far such a batch is, and its scores in the order you sent them',
    needs: 'scores:read',
    path: z.strictObject({
      goal: GOAL,
      batch: z
        .string()
        .regex(/^bat_\w{26}$/, 'Use a batch_id.')
        .describe('The batch_id'),
    }),
    query: z.strictObject({ ...HOW_MANY, ...CURSOR }),
    sample: { goal: 'clients-who-may-leave', batch: BATCH.batch_id },
    answer: z.strictObject({
      ...batch,
      results: z
        .array(
          z.strictObject({
            row: z.int().describe('Which line it was on'),
            record_id: z.string().nullable(),
            probability: z.number().optional().describe('Left out with everything after it when there are problems'),
            band: band.optional(),
            chances: score.shape.chances,
            starting_point: z.number().optional(),
            value_at_risk: score.shape.value_at_risk,
            reasons: reasons.optional(),
            warnings: said.optional(),
            problems: said.optional().describe('Why this one was not scored'),
          }),
        )
        .describe('Empty until it is done'),
      next_cursor: next,
    }),
    example: {
      ...BATCH,
      status: 'done',
      ...{ model_version: 2, model_tested: true, scored: 1, high: 1 },
      results: [
        {
          ...{ row: 1, record_id: 'NEW-1', probability: 0.4312, band: 'high', starting_point: 0.0567 },
          ...{ value_at_risk: { amount: 7503, currency: 'GBP' }, reasons: REASONS, warnings: [] },
        },
        { row: 2, record_id: 'NEW-2', problems: [{ field: 'Monthly Fee', message: 'Enter a number.' }] },
      ],
      next_cursor: null,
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
          model_tested: tested,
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
          model_tested: true,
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
      model_tested: tested,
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
      model_tested: true,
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
  'PUT /tables/{table}/records/{id}': {
    does: 'Add or change one record, until a copy of its table has it',
    needs: 'records:write',
    path: z.strictObject({
      table: z
        .string()
        .min(1, 'Enter the name of a table.')
        .max(300, 'This name is too long.')
        .describe('The main table of a question: its name, encoded for an address, or its ID'),
      id: RECORD.refine((id) => id === id.trim(), 'Leave out the spaces around the ID.').describe(
        'The ID of the record, encoded for an address',
      ),
    }),
    body: z.strictObject({
      record: Row.describe(
        'By the names of its columns. Those that are left out stay as they are, and null says that a value is not known',
      ),
    }),
    send: { record: { 'Monthly Fee': 1450, 'Support Plan': 'Premium' } },
    sample: { table: 'Clients', id: 'C-1002' },
    answer: z.strictObject({
      table: z.string().describe('The name of the table'),
      record_id: z.string(),
      at: z.iso
        .datetime()
        .describe('When it was kept. A copy that is started after this and has the record replaces it'),
      new: z.boolean().describe('True when nobody with this ID was in the last scoring run'),
    }),
    example: { table: 'Clients', record_id: 'C-1002', at: '2026-12-28T09:12:03.518Z', new: false },
  },
  'GET /goals/{goal}/models': {
    does: 'Versions and how each did in its test, newest first',
    needs: 'models:read',
    path: z.strictObject({ goal: GOAL }),
    query: z.strictObject(CURSOR),
    sample: { goal: 'clients-who-may-leave' },
    answer: z.strictObject({
      models: z.array(
        z.strictObject({
          model_version: z.int(),
          stage: z.enum(['candidate', 'waiting', 'live', 'retired']).describe('Only the live one answers'),
          created_at: z.iso.datetime(),
          method: z.enum(Method.options),
          quality: z.enum(Quality.options).describe('How it did in its test'),
          low_confidence: z.boolean().describe('It learned from few records, so take care'),
          ranking: z
            .number()
            .describe(
              'How often it puts a record for which it happened above one for which it did not. 0.5 is no better than guessing',
            ),
          riskiest_tenth: z
            .strictObject({ rows: z.int(), found: z.int(), by_chance: z.int() })
            .describe(
              'Of its riskiest tenth, for how many it really happened, and for how many it would have by chance. Each record counts once for every month of the test',
            ),
        }),
      ),
      next_cursor: next,
    }),
    example: {
      models: [
        {
          model_version: 2,
          stage: 'live',
          created_at: '2026-12-27T14:02:11.093Z',
          method: 'boosted_trees',
          quality: 'useful',
          low_confidence: false,
          ranking: 0.781,
          riskiest_tenth: { rows: 274, found: 34, by_chance: 8 },
        },
      ],
      next_cursor: null,
    },
  },
} as const satisfies Record<string, PublicCall>;
export type PublicCallName = keyof typeof PUBLIC_CALLS;
export type PublicAnswer<N extends PublicCallName> = z.infer<(typeof PUBLIC_CALLS)[N]['answer']>;
type Given<C, K extends string> = C extends Record<K, infer S extends z.ZodType> ? z.infer<S> : undefined;
export interface PublicAsked<N extends PublicCallName> {
  path: Given<(typeof PUBLIC_CALLS)[N], 'path'>;
  query: Given<(typeof PUBLIC_CALLS)[N], 'query'>;
  body: Given<(typeof PUBLIC_CALLS)[N], 'body'>;
}

/** In a minute, for one key (SEC-17). */
export const REQUESTS_A_MINUTE = 600;
/** How a call can be sent again without doing anything twice. */
export const RETRY =
  'Any words of your own, up to 200 characters. The same request with the same ones gives the same answer for 24 hours';
/** What each status means and what to do about it. */
export const PUBLIC_REFUSALS: Readonly<Record<string, string>> = {
  401: 'The key is missing or wrong, or it was revoked or has ended.',
  403: 'The key does not have the permission that this needs, or may not be used from this address. Or something else has to be done first, and “detail” says what.',
  404: 'There is nothing at this address, or not in the workspace of this key.',
  409: 'No version is ready to answer yet, or the Idempotency-Key was used for another request. “detail” says which, and whether to ask again.',
  413: 'Too much was sent at once.',
  422: 'Something in the request is wrong. “errors” names each field and what to do.',
  429: `More than ${REQUESTS_A_MINUTE} requests in a minute, or too many at once. Wait for as many seconds as the header Retry-After says.`,
  500: 'It was our fault, and nothing was changed. Try again in a minute.',
};

/** What many records are sent as: one after the other, each on a line. */
export const LINES = 'application/x-ndjson';
export const asLines = (send: object | undefined) =>
  [send]
    .flat()
    .map((each) => JSON.stringify(each))
    .join('\n');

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
  const sent = (type: string, schema: z.ZodType, example: unknown) => ({
    required: true,
    content: { [type]: { schema: inOne(schema, 'input'), example } },
  });
  const paths: Record<string, Record<string, object>> = {};
  for (const [name, { does, needs, answer, example, ...given }] of Object.entries(calls)) {
    const [method = '', path = ''] = name.split(' ');
    const retry = {
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      description: RETRY,
      schema: { type: 'string', maxLength: 200 },
    };
    paths[path] = {
      ...paths[path],
      [method.toLowerCase()]: {
        operationId: `${method.toLowerCase()}${path.replaceAll(/\W+(\w?)/g, (_, next: string) => next.toUpperCase())}`,
        summary: does,
        description: needs ? `The key needs “${needs}”.` : 'Any key may ask.',
        parameters: [...named('path', given.path), ...named('query', given.query), ...(given.retry ? [retry] : [])],
        ...(given.body && { requestBody: sent('application/json', given.body, given.send) }),
        ...(given.lines && { requestBody: sent(LINES, given.lines, asLines(given.send)) }),
        responses: {
          [given.lines ? 202 : 200]: {
            description: does,
            content: { 'application/json': { schema: inOne(answer), example } },
          },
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
 * Code that makes one call, for the Guide. A test runs all of these as they are. The key is in `CHURNGRID_API_KEY`. A
 * refusal ends each of them as a failure and shows its reason, or a nightly job would seem to have worked.
 */
export const samplesOf = (address: string, name: PublicCallName, goal?: string) => {
  const { send, ...call }: PublicCall = PUBLIC_CALLS[name];
  // The question that somebody has open, so that they can run it as it is
  const sample: Record<string, string> = { ...call.sample, ...(goal && { goal }) };
  const [method, called] = name.split(' ');
  const path = called?.replace(/\{(\w+)\}/g, (_, part: string) => sample[part] ?? '');
  const url = `${address}/v1${path}`;
  const json = JSON.stringify(send);
  const many = Array.isArray(send);
  return {
    // With something to send, curl takes POST by itself
    curl: `curl ${method === 'PUT' ? '-X PUT ' : ''}--fail-with-body --max-time 10 "${url}" \\
  -H "Authorization: Bearer $CHURNGRID_API_KEY"${
    send
      ? ` \\
  -H "Content-Type: ${many ? LINES : 'application/json'}" \\
  --data-binary '${many ? asLines(send) : json}'`
      : ''
  }
`,
    python: `import json, os, sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

request = Request(
    "${url}",
    headers={"Authorization": "Bearer " + os.environ["CHURNGRID_API_KEY"]},${
      send
        ? `
    method="${method}",
    data=${many ? `"\\n".join(json.dumps(each) for each in ${json})` : `json.dumps(${json})`}.encode(),`
        : ''
    }
)
try:
    with urlopen(request, timeout=10) as answer:
        print(json.dumps(json.load(answer), indent=2))
except HTTPError as refused:
    sys.exit(refused.read().decode())
`,
    js: `const answer = await fetch("${url}", {
  headers: { Authorization: \`Bearer \${process.env.CHURNGRID_API_KEY}\` },${
    send
      ? `
  method: "${method}",
  body: ${many ? `${json}.map((each) => JSON.stringify(each)).join("\\n")` : `JSON.stringify(${json})`},`
      : ''
  }
  signal: AbortSignal.timeout(10_000),
});
if (!answer.ok) throw new Error(await answer.text());
console.log(JSON.stringify(await answer.json(), null, 2));
`,
  };
};
