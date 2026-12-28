import { HUBSPOT_RECORDS, HUBSPOT_SCOPES, type HubSpotRecord } from '@churngrid/contract';
import { type Answer, EgressError, type Outside } from '@churngrid/egress';
import { z } from 'zod';

const API = 'https://api.hubapi.com';
/** HubSpot supports a dated version for 18 months (docs/HUBSPOT.md). */
const VERSION = '2026-09';
const MOST = 4 * 1024 * 1024;

/**
 * Why HubSpot did not do as it was asked. `ended`: it no longer knows the connection. `denied`: the access token does
 * not open this. `busy`: too many calls. `away`: it cannot be reached, or something is wrong there.
 */
export type HubSpotProblem = 'ended' | 'denied' | 'busy' | 'away' | 'refused';
/** Says what went wrong and never what was sent or answered, which could be a token. */
export class HubSpotError extends Error {
  override readonly name = 'HubSpotError';
  readonly problem: HubSpotProblem;
  constructor(problem: HubSpotProblem) {
    super(`HubSpot: ${problem}`);
    this.problem = problem;
  }
}

const Tokens = z.object({
  access_token: z.string().min(1).max(4000),
  refresh_token: z.string().min(1).max(4000),
  expires_in: z.number().positive(),
  /** The account. */
  hub_id: z.number().int().positive(),
});
export type Tokens = z.infer<typeof Tokens>;
const Account = z.object({ portalName: z.string().optional() });
const Properties = z.object({
  results: z.array(
    z.object({ name: z.string(), label: z.string(), type: z.string(), hidden: z.boolean().default(false) }),
  ),
});
export type Property = z.infer<typeof Properties>['results'][number];

/** The app that whoever runs ChurnGrid has made at HubSpot. */
export interface App {
  id: string;
  secret: string;
}

/** The calls to HubSpot. All of them go through the guard, on behalf of one organisation. */
export class HubSpotApi {
  readonly #outside: Outside;
  readonly #app: App;
  constructor(outside: Outside, app: App) {
    this.#outside = outside;
    this.#app = app;
  }

  /** Where somebody approves the app. */
  static approval(app: App, at: string, back: string, state: string): string {
    const url = new URL(at);
    const asked = { client_id: app.id, redirect_uri: back, scope: Object.keys(HUBSPOT_SCOPES).join(' '), state };
    for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, value);
    return url.href;
  }

  exchange(org: string, code: string, back: string): Promise<Tokens> {
    return this.#tokens(org, { grant_type: 'authorization_code', code, redirect_uri: back });
  }
  renew(org: string, refreshToken: string): Promise<Tokens> {
    return this.#tokens(org, { grant_type: 'refresh_token', refresh_token: refreshToken });
  }
  account(org: string, access: string) {
    return this.#ask(org, access, 'GET', `/account-info/${VERSION}/details`, Account);
  }
  /** Takes the app out of the account. HubSpot tells its administrators by email. */
  async uninstall(org: string, access: string): Promise<void> {
    await this.#send(org, access, 'DELETE', `/appinstalls/${VERSION}/external-install`);
  }
  async properties(org: string, access: string, record: HubSpotRecord): Promise<Property[]> {
    const path = `/crm/properties/${VERSION}/${HUBSPOT_RECORDS[record].type}`;
    return (await this.#ask(org, access, 'GET', path, Properties)).results;
  }

  async #tokens(org: string, form: Record<string, string>): Promise<Tokens> {
    const answer = await this.#call(org, {
      method: 'POST',
      url: `${API}/oauth/${VERSION}/token`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, client_id: this.#app.id, client_secret: this.#app.secret }).toString(),
    });
    if (answer.status === 200) return understood(answer, Tokens);
    // Anything else, such as a wrong secret of the app, is no reason to give a customer's connection up
    if (/"(invalid_grant|BAD_REFRESH_TOKEN)"/.test(answer.body)) throw new HubSpotError('ended');
    throw problemOf(answer);
  }
  async #ask<T>(org: string, access: string, method: string, path: string, shape: z.ZodType<T>): Promise<T> {
    return understood(await this.#send(org, access, method, path), shape);
  }
  async #send(org: string, access: string, method: string, path: string): Promise<Answer> {
    const headers = { authorization: `Bearer ${access}` };
    const answer = await this.#call(org, { method, url: `${API}${path}`, headers });
    if (answer.status >= 200 && answer.status < 300) return answer;
    throw problemOf(answer);
  }
  async #call(org: string, request: Parameters<Outside['send']>[1]): Promise<Answer> {
    try {
      return await this.#outside.send({ org, job: null }, request, MOST);
    } catch (error) {
      if (error instanceof EgressError) throw new HubSpotError('away');
      throw error;
    }
  }
}

const problemOf = ({ status }: Answer) => {
  if (status === 401 || status === 403) return new HubSpotError('denied');
  if (status === 429) return new HubSpotError('busy');
  // 477 is an account on its way to another data centre
  return new HubSpotError(status >= 500 || status === 423 || status === 477 ? 'away' : 'refused');
};
function understood<T>(answer: Answer, shape: z.ZodType<T>): T {
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    throw new HubSpotError('away');
  }
  const read = shape.safeParse(body);
  if (!read.success) throw new HubSpotError('away');
  return read.data;
}
