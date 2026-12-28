import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openApi, PROBLEMS, PUBLIC_CALLS, PUBLIC_REFUSALS, type PublicCall, problem } from '../src/index.ts';

const calls: Record<string, PublicCall> = {
  ...PUBLIC_CALLS,
  'GET /runs': {
    does: 'Scoring runs, newest first',
    needs: 'scores:read',
    answer: z.strictObject({ runs: z.array(z.string()) }),
    example: { runs: ['run_1'] },
  },
};
const described = openApi('https://churngrid.example', calls);

describe('the description of the public API', () => {
  it('has examples that are what is really answered', () => {
    for (const { answer, example } of Object.values(PUBLIC_CALLS)) expect(answer.parse(example)).toEqual(example);
  });
  it('describes every call, with its permission and all that can go wrong', () => {
    expect(described).toMatchObject({ openapi: '3.1.0', servers: [{ url: 'https://churngrid.example/v1' }] });
    expect(Object.keys(described.paths)).toEqual(['/key', '/runs']);
    expect(described.paths['/runs']?.get).toMatchObject({
      operationId: 'getRuns',
      description: 'The key needs “scores:read”.',
    });
    const get = described.paths['/key']?.get as { responses: object } | undefined;
    expect(Object.keys(get?.responses ?? {})).toEqual(['200', ...Object.keys(PUBLIC_REFUSALS)]);
  });
  it('leads nowhere that does not exist, and its schemas take its examples and a refusal', () => {
    const at = (path: string) =>
      path
        .slice(2)
        .split('/')
        .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], described);
    for (const [, ref = ''] of JSON.stringify(described).matchAll(/"\$ref":"([^"]+)"/g))
      expect(at(ref), ref).toBeDefined();
    const ajv = new Ajv2020();
    addFormats.default(ajv);
    for (const methods of Object.values(described.paths))
      for (const call of Object.values(methods)) {
        const { responses } = call as {
          responses: Record<string, { content: Record<string, { schema: object; example: object }> }>;
        };
        const json = responses[200]?.content['application/json'];
        expect(json && ajv.validate(json.schema, json.example), ajv.errorsText()).toBe(true);
      }
    // What is added later has to pass too, or it would break whoever checks answers with an older copy (FR-123)
    const refusal = { ...problem('bad-key', 'x'), added_later: 1 };
    expect(ajv.validate(described.components.schemas.Problem, refusal), ajv.errorsText()).toBe(true);
    expect(JSON.stringify(described)).not.toContain('"additionalProperties":false');
  });
  it('knows every status that a refusal of the public API can have', () => {
    const statuses = (['bad-key', 'not-allowed', 'not-found', 'too-many-requests', 'unexpected'] as const).map((kind) =>
      String(PROBLEMS[kind].status),
    );
    expect(Object.keys(PUBLIC_REFUSALS)).toEqual(expect.arrayContaining(statuses));
  });
});
