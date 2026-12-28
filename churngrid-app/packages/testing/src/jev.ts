import { randomBytes } from 'node:crypto';
import { type Said, startStandIn } from './stand-in.ts';

/*
 * A stand-in for Jev, on this machine only. It speaks as the public documentation says (docs/JEV.md), and what it answers
 * comes from a few words in the note. Nothing here has met the real one, and it says nothing about how good that is.
 */

const JEV_HOST = 'api.typesafe.ai';

interface Question {
  type: 'noul' | 'choice' | 'score';
  instructions: string;
  criteria?: Record<string, string | null> | string[];
}
export interface JevAsked {
  model: string;
  state: { note: string };
  questions: Record<string, Question>;
}
const UNHAPPY = /unhappy|slow|again|waiting|complain|cancel/i;

/** The chance of each answer, the likeliest first in what the note says and in what it is asked. */
function judge(note: string, { type, criteria }: Question): object {
  if (type === 'noul') return { type, noul: UNHAPPY.test(note) ? 0.94 : 0.03 };
  const names = Array.isArray(criteria) ? criteria : Object.keys(criteria ?? {});
  const word = (name: string) => name.toLowerCase().split(' ')[0] ?? '';
  const named = names.findIndex((name) => note.toLowerCase().includes(word(name)));
  const most = named >= 0 ? named : names.length - 1;
  const chances = names.map((_, i) => (i === most ? 0.8 : 0.2 / Math.max(1, names.length - 1)));
  const under = (key: (i: number) => string) => Object.fromEntries(chances.map((c, i) => [key(i), c]));
  if (type === 'choice')
    return { type, choice: names[most], confidence: 0.8, probabilities: under((i) => names[i] ?? '') };
  return { type, score: most, confidence: 0.8, legend: names, probabilities: under(String) };
}

export async function startJev() {
  const jev = {
    key: `made-up-key-${randomBytes(12).toString('hex')}`,
    /** Every question that arrived, as it was sent. */
    asked: [] as JevAsked[],
    /** Answers with this status or this body instead, or hangs up for 0. */
    fault: undefined as number | object | undefined,
    /** How many more questions it answers before it says that these were too many. */
    allows: Number.POSITIVE_INFINITY,
    /** Done with each question before it is answered. */
    meanwhile: async () => {},
  };
  const server = await startStandIn(JEV_HOST, async ({ method, url, headers, body }): Promise<Said | undefined> => {
    if (headers.authorization !== `Bearer ${jev.key}`) return { status: 401, body: { detail: 'Invalid API key' } };
    if (method === 'GET' && url.pathname === '/v1/models')
      return typeof jev.fault === 'number'
        ? { status: jev.fault }
        : { status: 200, body: { data: [{ id: 'jev-1.16.0' }] } };
    if (method !== 'POST' || url.pathname !== '/v1/systemone') return { status: 404 };
    const asked = JSON.parse(body) as JevAsked;
    jev.asked.push(asked);
    await jev.meanwhile();
    if (jev.fault === 0) return undefined;
    if (typeof jev.fault === 'number') return { status: jev.fault };
    if (jev.fault) return { status: 200, body: jev.fault };
    if (jev.allows-- <= 0) return { status: 429, headers: { 'retry-after': '2' } };
    const { note } = asked.state;
    return {
      status: 200,
      body: {
        answers: Object.fromEntries(Object.entries(asked.questions).map(([id, q]) => [id, judge(note, q)])),
        usage: { input_tokens: 60 + Math.ceil(body.length / 4), output_tokens: 8 },
      },
    };
  });
  return Object.assign(jev, server);
}
