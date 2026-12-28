import { createHmac } from 'node:crypto';
import type { WebhookEvent } from '@churngrid/contract';
import { EgressError, type EgressProblem, type Outside } from '@churngrid/egress';

/** What came of one call: a status, or why there was none. */
export interface Said {
  answer: number | null;
  /** `own-fault` is anything that went wrong before it could be called. */
  problem: EgressProblem | 'own-fault' | null;
}
export const arrived = ({ answer }: Said) => answer !== null && answer >= 200 && answer < 300;

/** HMAC-SHA256 of `timestamp.body`, in hexadecimal (FR-128). */
export const sign = (secret: string, timestamp: string, body: string) =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

export const headersFor = (secret: string, type: string, body: string) => {
  // The time of this try, not of the event, or a later try would look like an old call that somebody repeats
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'ChurnGrid',
    'ChurnGrid-Event': type,
    'ChurnGrid-Timestamp': timestamp,
    'ChurnGrid-Signature': sign(secret, timestamp, body),
  };
};

/** Calls an address once, through the guard, which looks at where it leads every time (FR-129). */
export async function call(
  outside: Outside,
  org: string,
  { url, headers, body }: { url: string; headers: Record<string, string>; body: string },
): Promise<Said> {
  try {
    const { status } = await outside.send(
      { org, job: null },
      { url, body, headers },
      // Nobody reads what it says
      256 * 1024,
    );
    return { answer: status, problem: null };
  } catch (error) {
    if (error instanceof EgressError) return { answer: null, problem: error.problem };
    throw error;
  }
}

export const bodyOf = (
  id: string,
  type: WebhookEvent,
  more: { workspace: string; goal: string | null; data: object; test?: true },
) => {
  const { workspace, goal, data, test } = more;
  return JSON.stringify({ id, type, at: new Date().toISOString(), ...(test && { test }), workspace, goal, data });
};
