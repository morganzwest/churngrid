import { createHash, createHmac, randomBytes } from 'node:crypto';
import { startStandIn } from './stand-in.ts';

/*
 * A stand-in for HubSpot, on this machine only. It behaves as HubSpot's public documentation says (docs/HUBSPOT.md).
 * Nothing here has met the real one, and every account in it is made up.
 */

export const HUBSPOT_HOST = 'api.hubapi.com';
const VERSION = '2026-09';

interface Property {
  name: string;
  label: string;
  type: 'string' | 'number' | 'date' | 'datetime' | 'enumeration' | 'bool';
  hidden?: boolean;
}
const property = (name: string, label: string, type: Property['type'] = 'string'): Property => ({ name, label, type });
const always = [
  property('hs_object_id', 'Record ID', 'number'),
  property('createdate', 'Create date', 'datetime'),
  { ...property('hs_internal_note', 'Internal'), hidden: true },
];
const PROPERTIES: Record<string, Property[]> = {
  '0-1': [
    ...always,
    property('email', 'Email'),
    property('firstname', 'First name'),
    property('lastname', 'Last name'),
    property('lifecyclestage', 'Lifecycle stage', 'enumeration'),
  ],
  '0-2': [
    ...always,
    property('name', 'Company name'),
    property('domain', 'Company domain name'),
    property('city', 'City'),
    property('client_id', 'Client ID'),
    property('accounts_ref', 'Accounts reference'),
    property('annualrevenue', 'Annual revenue', 'number'),
  ],
  '0-3': [
    ...always,
    property('dealname', 'Deal name'),
    property('amount', 'Amount', 'number'),
    property('dealstage', 'Deal stage', 'enumeration'),
  ],
  '0-5': [...always, property('subject', 'Ticket name'), property('hs_pipeline_stage', 'Ticket status', 'enumeration')],
};

interface Install {
  refresh: string;
  /** Every access token with the time it ends. */
  access: Map<string, number>;
}
export async function startHubSpot() {
  const server = await startStandIn(HUBSPOT_HOST, ({ method, url, headers, body }) => {
    hubspot.asked.push(`${method} ${url.pathname}`);
    const { fault } = url.pathname.includes(hubspot.faultAt) ? hubspot : {};
    if (fault === 0) return undefined;
    const [status, said] = fault
      ? problem(fault, fault === 429 ? 'RATE_LIMITS' : 'INTERNAL_ERROR')
      : answer(method, url, headers, body);
    return { status, body: said };
  });
  const app = { id: 'made-up-client-id', secret: 'made-up-client-secret' };
  const names = new Map<number, string>();
  const installs = new Map<number, Install>();
  const codes = new Map<string, { portal: number; back: string }>();
  /** By type and ID, as `0-2/301`. */
  const records = new Map<string, Record<string, string | null>>();
  /** What an app has added to each type. */
  const added = new Map<string, Property[]>();
  /** Workflow steps that were told to wait, and what they were told in the end. */
  const waiting = new Map<string, object | undefined>();
  const propertiesOf = (type: string) => [...(PROPERTIES[type] ?? []), ...(added.get(type) ?? [])];
  const token = (what: string) => `made-up-${what}-${randomBytes(12).toString('hex')}`;

  const hubspot = {
    ...server,
    app,
    /** Every request that arrived, without its body, which may hold a token. */
    asked: [] as string[],
    /** Answers every request with this instead, or not at all for 0. */
    fault: undefined as number | undefined,
    /** Only for a path that holds this. */
    faultAt: '',
    /** Whether renewing gives another refresh token and ends the old one. The documentation leaves that open. */
    replaces: true,
    installs,
    records,
    added,
    waiting,
    /** The headers of a request that a workflow makes. Only version 2 is documented for that. */
    signed(url: string, body: string, { version = 2, at = Date.now(), secret = app.secret } = {}) {
      const headers = { 'content-type': 'application/json', 'x-hubspot-signature-version': `v${version}` };
      const plain = createHash('sha256').update(`${secret}POST${url}${body}`).digest('hex');
      if (version === 2) return { ...headers, 'x-hubspot-signature': plain };
      const mac = createHmac('sha256', secret).update(`POST${url}${body}${at}`).digest('base64');
      return { ...headers, 'x-hubspot-signature-v3': mac, 'x-hubspot-request-timestamp': String(at) };
    },
    /** Somebody approves the app for one account. Gives the address they are sent back to. */
    approve(address: string, portal: number, name = 'Harbour demo account'): string {
      const query = new URL(address).searchParams;
      if (query.get('client_id') !== app.id || !query.get('scope')?.split(' ').includes('oauth'))
        throw new Error('HubSpot does not know this app');
      const back = new URL(query.get('redirect_uri') ?? '');
      const code = token('code');
      codes.set(code, { portal, back: back.href });
      names.set(portal, name);
      back.search = new URLSearchParams({ code, state: query.get('state') ?? '' }).toString();
      return back.href;
    },
    /** An administrator removes the app over there. */
    remove: (portal: number) => void installs.delete(portal),
  };
  const groups = new Set<string>();
  type Said = [status: number, body?: object];
  const problem = (status: number, category: string): Said => [status, { status: 'error', category }];

  function tokens(form: URLSearchParams): Said {
    if (form.get('client_id') !== app.id || form.get('client_secret') !== app.secret)
      return [401, { error: 'invalid_client', status: 'BAD_CLIENT_SECRET' }];
    const bad = (what: string): Said => [400, { error: 'invalid_grant', status: what }];
    let portal: number;
    if (form.get('grant_type') === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      if (!code || code.back !== form.get('redirect_uri')) return bad('BAD_AUTH_CODE');
      portal = code.portal;
    } else {
      const found = [...installs].find(([, i]) => i.refresh === form.get('refresh_token'));
      if (!found) return bad('BAD_REFRESH_TOKEN');
      portal = found[0];
    }
    const install = installs.get(portal) ?? { refresh: token('refresh'), access: new Map() };
    if (hubspot.replaces) install.refresh = token('refresh');
    const access = token('access');
    install.access.set(access, Date.now() + 1800_000);
    installs.set(portal, install);
    const { refresh } = install;
    return [
      200,
      { token_type: 'bearer', access_token: access, refresh_token: refresh, hub_id: portal, expires_in: 1800 },
    ];
  }

  function answer(method: string, url: URL, headers: Record<string, unknown>, body: string): Said {
    if (url.pathname === `/oauth/${VERSION}/token` && method === 'POST') return tokens(new URLSearchParams(body));
    const given = String(headers.authorization ?? '').replace(/^Bearer /, '');
    const [portal] = [...installs].find(([, i]) => (i.access.get(given) ?? 0) > Date.now()) ?? [];
    if (portal === undefined) return problem(401, 'INVALID_AUTHENTICATION');
    const what = `${method} ${url.pathname}`;
    if (what === `GET /account-info/${VERSION}/details`)
      return [200, { portalId: portal, portalName: names.get(portal), accountType: 'DEVELOPER_TEST' }];
    if (what === `DELETE /appinstalls/${VERSION}/external-install`) {
      installs.delete(portal);
      return [204];
    }
    const [, type = ''] = new RegExp(`^GET /crm/properties/${VERSION}/([\\w-]+)$`).exec(what) ?? [];
    if (PROPERTIES[type]) return [200, { results: propertiesOf(type) }];
    const [, made = '', group] = new RegExp(`^POST /crm/properties/${VERSION}/([\\w-]+)(/groups)?$`).exec(what) ?? [];
    if (PROPERTIES[made]) {
      const { name, label, type } = JSON.parse(body);
      if (group) {
        if (groups.has(made)) return problem(409, 'CONFLICT');
        groups.add(made);
        return [201, { name, label }];
      }
      if (propertiesOf(made).some((p) => p.name === name)) return problem(409, 'CONFLICT');
      added.set(made, [...(added.get(made) ?? []), { name, label, type }]);
      return [201, { name, label, type }];
    }
    const [, id = ''] = new RegExp(`/crm/objects/${VERSION}/([\\w-]+/\\d+)$`).exec(url.pathname) ?? [];
    const record = records.get(id);
    if (record && method === 'GET') {
      const asked = url.searchParams.get('properties')?.split(',') ?? [];
      return [200, { id: id.split('/')[1], properties: Object.fromEntries(asked.map((p) => [p, record[p] ?? null])) }];
    }
    if (record && method === 'PATCH') {
      const { properties } = JSON.parse(body);
      const known = propertiesOf(id.split('/')[0] ?? '');
      if (!Object.keys(properties).every((name) => known.some((p) => p.name === name)))
        return problem(400, 'VALIDATION_ERROR');
      Object.assign(record, properties);
      return [200, { id: id.split('/')[1], properties: record }];
    }
    const [, step = ''] =
      new RegExp(`^POST /automation/actions/callbacks/${VERSION}/([^/]+)/complete$`).exec(what) ?? [];
    if (waiting.has(step)) {
      waiting.set(step, JSON.parse(body));
      return [204];
    }
    return problem(404, 'OBJECT_NOT_FOUND');
  }

  return hubspot;
}
export type StandInHubSpot = Awaited<ReturnType<typeof startHubSpot>>;
