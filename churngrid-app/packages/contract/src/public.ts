import { z } from 'zod';
import { KEY_PERMISSIONS, type KeyPermission } from './keys.ts';
import { Problem } from './problems.ts';

/** One thing that other systems can ask for. What is answered, described and shown comes from here (FR-124). */
export interface PublicCall {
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
} as const satisfies Record<string, PublicCall>;
export type PublicCallName = keyof typeof PUBLIC_CALLS;
export type PublicAnswer<N extends PublicCallName> = z.infer<(typeof PUBLIC_CALLS)[N]['answer']>;

/** In a minute, for one key (SEC-17). */
export const REQUESTS_A_MINUTE = 600;
/** What each status means and what to do about it. */
export const PUBLIC_REFUSALS: Readonly<Record<string, string>> = {
  401: 'The key is missing or wrong, or it was revoked or has ended.',
  403: 'The key does not have the permission that this needs, or may not be used from this address.',
  404: 'There is nothing at this address, or not in the workspace of this key.',
  413: 'Too much was sent at once.',
  429: `More than ${REQUESTS_A_MINUTE} requests in a minute. Wait for as many seconds as the header Retry-After says.`,
  500: 'It was our fault, and nothing was changed. Try again in a minute.',
};

/** The same, for programs that read OpenAPI 3.1. `address` is where this installation is. */
export function openApi(address: string, calls: Readonly<Record<string, PublicCall>> = PUBLIC_CALLS) {
  const inOne = (schema: z.ZodType) => {
    const {
      $schema: _,
      $ref,
      $defs,
      ...rest
    } = z.toJSONSchema(schema, {
      reused: 'inline',
      // We send nothing else today. Whoever checks answers with this must still take what is added later (FR-123)
      override: ({ jsonSchema }) => {
        if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
      },
    });
    // A schema with an ID is given as a reference to itself
    return $ref ? { ...$defs?.[$ref.replace('#/$defs/', '')], id: undefined } : rest;
  };
  const paths: Record<string, Record<string, object>> = {};
  for (const [name, { does, needs, answer, example }] of Object.entries(calls)) {
    const [method = '', path = ''] = name.split(' ');
    paths[path] = {
      ...paths[path],
      [method.toLowerCase()]: {
        operationId: `${method.toLowerCase()}${path.replaceAll(/\W+(\w?)/g, (_, next: string) => next.toUpperCase())}`,
        summary: does,
        description: needs ? `The key needs “${needs}”.` : 'Any key may ask.',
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
  const url = `${address}/v1${name.split(' ')[1]}`;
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
        print(json.load(answer))
except HTTPError as refused:
    sys.exit(json.load(refused)["detail"])
`,
    js: `const answer = await fetch("${url}", {
  headers: { Authorization: \`Bearer \${process.env.CHURNGRID_KEY}\` },
  signal: AbortSignal.timeout(10_000),
});
if (!answer.ok) throw new Error((await answer.json()).detail);
console.log(await answer.json());
`,
  };
};
