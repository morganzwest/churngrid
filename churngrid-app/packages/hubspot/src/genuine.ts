import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const MAX_AGE = 5 * 60_000;
export interface SignedRequest {
  method: string;
  /** The public address from the settings, and never the Host header. */
  url: string;
  /** As it arrived. Reading it first and writing it again would change it. */
  body: string;
  header: (name: string) => string | undefined;
}

/** Whether HubSpot made this request for our app (FR-131, 17.8). Nothing in it is believed before that. */
export function isGenuine({ method, url, body, header }: SignedRequest, secret: string, now = Date.now()): boolean {
  const v3 = header('x-hubspot-signature-v3');
  if (v3 !== undefined) {
    const sent = Number(header('x-hubspot-request-timestamp') || Number.NaN);
    if (!(Math.abs(now - sent) <= MAX_AGE)) return false;
    // Our addresses have nothing in them that HubSpot would decode first
    const text = method + url + body + String(sent);
    return same(Buffer.from(v3, 'base64'), createHmac('sha256', secret).update(text).digest());
  }
  // Version 2, which HubSpot documents for workflow actions. It holds no time: the callback ID stops a repeat
  const got = Buffer.from(header('x-hubspot-signature') ?? '', 'hex');
  return same(
    got,
    createHash('sha256')
      .update(secret + method + url + body)
      .digest(),
  );
}
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
