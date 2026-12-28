import { createHash, createHmac, randomBytes } from 'node:crypto';
import { startStandIn } from './stand-in.ts';

/*
 * A stand-in for HubSpot, on this machine only. It behaves as HubSpot's public documentation says (docs/HUBSPOT.md).
 * Nothing here has met the real one, and every account in it is made up.
 */

const HUBSPOT_HOST = 'api.hubapi.com';
const VERSION = '2026-09';

interface Property {
  name: string;
  label: string;
  type: 'string' | 'number' | 'date' | 'datetime' | 'enumeration' | 'bool';
  hidden?: boolean;
  /** Whether every account has it, and nobody made it. */
  hubspotDefined?: boolean;
}
const own = (...all: Property[]): Property[] => all.map((p) => ({ ...p, hubspotDefined: true }));
const property = (name: string, label: string, type: Property['type'] = 'string'): Property => ({ name, label, type });
const always = (changed = 'hs_lastmodifieddate') =>
  own(
    property('hs_object_id', 'Record ID', 'number'),
    property('createdate', 'Create date', 'datetime'),
    property(changed, 'Last modified date', 'datetime'),
    property('hs_time_in_first_stage', 'Time in the first stage', 'number'),
    { ...property('hs_internal_note', 'Internal'), hidden: true },
  );
const PROPERTIES: Record<string, Property[]> = {
  '0-1': [
    ...always('lastmodifieddate'),
    ...own(
      property('email', 'Email'),
      property('firstname', 'First name'),
      property('lastname', 'Last name'),
      property('lifecyclestage', 'Lifecycle stage', 'enumeration'),
    ),
  ],
  '0-2': [
    ...always(),
    ...own(
      property('name', 'Company name'),
      property('domain', 'Company domain name'),
      property('city', 'City'),
      property('annualrevenue', 'Annual revenue', 'number'),
    ),
    property('client_id', 'Client ID'),
    property('accounts_ref', 'Accounts reference'),
  ],
  '0-3': [
    ...always(),
    ...own(
      property('dealname', 'Deal name'),
      property('amount', 'Amount', 'number'),
      property('dealstage', 'Deal stage', 'enumeration'),
    ),
  ],
  '0-5': [
    ...always(),
    ...own(property('subject', 'Ticket name'), property('hs_pipeline_stage', 'Ticket status', 'enumeration')),
  ],
};
const changedIn = (type: string) => (type === '0-1' ? 'lastmodifieddate' : 'hs_lastmodifieddate');
const CITIES = ['Leeds', 'Cardiff', 'Glasgow', 'Norwich', 'Exeter'];
const STAGES = ['appointmentscheduled', 'contractsent', 'closedwon', 'closedlost'];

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
  /** The records of one type that belong to one of another, as `0-3/9 0-2`. The first is the main one. */
  const links = new Map<string, string[]>();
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
    /** How many searches the other apps of an account make in a second. All together may make five. */
    others: 0,
    /** Whether renewing gives another refresh token and ends the old one. The documentation leaves that open. */
    replaces: true,
    installs,
    records,
    links,
    added,
    waiting,
    /** Somebody makes a record over there, or changes one. */
    put(type: string, id: number, properties: Record<string, string | null>, at = new Date()) {
      const key = `${type}/${id}`;
      const when = at.toISOString();
      const old = records.get(key) ?? { hs_object_id: String(id), createdate: when };
      records.set(key, { ...old, ...properties, [changedIn(type)]: when });
    },
    /** So many made-up companies, each with a contact, a deal and sometimes a ticket. */
    fill(many: number) {
      for (let i = 0; i < many; i++) {
        const at = new Date(Date.UTC(2026, 0, 1 + (i % 330), 9, i % 60));
        const [company, contact, deal, ticket] = [1, 2, 3, 4].map((n) => n * 1_000_000_000 + i) as [
          number,
          number,
          number,
          number,
        ];
        const name = `Made-up company ${i + 1}`;
        const about = {
          client_id: `C-${1001 + i}`,
          city: CITIES[i % 5] ?? '',
          annualrevenue: String(40_000 + i * 750),
        };
        hubspot.put('0-2', company, { name, domain: `company${i + 1}.example`, ...about }, at);
        const email = `office@company${i + 1}.example`;
        hubspot.put('0-1', contact, { email, firstname: 'Sam', lastname: `Example ${i + 1}` }, at);
        hubspot.put(
          '0-3',
          deal,
          { dealname: `Support for ${name}`, amount: String(500 + i * 10), dealstage: STAGES[i % 4] ?? '' },
          at,
        );
        const to = { '0-2': [String(company)], '0-1': [String(contact)] };
        links.set(`0-1/${contact} 0-2`, to['0-2']);
        for (const [type, ids] of Object.entries(to)) links.set(`0-3/${deal} ${type}`, ids);
        if (i % 3) continue;
        hubspot.put('0-5', ticket, { subject: `Question ${i + 1}`, hs_pipeline_stage: String(1 + (i % 4)) }, at);
        for (const [type, ids] of Object.entries(to)) links.set(`0-5/${ticket} ${type}`, ids);
      }
    },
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
  /** When each account was searched during the last second. */
  const searches = new Map<number, number[]>();
  const tooMany = (portal: number) => {
    const now = Date.now();
    const lately = (searches.get(portal) ?? []).filter((at) => at > now - 1000);
    const over = lately.length + hubspot.others >= 5;
    searches.set(portal, over ? lately : [...lately, now]);
    return over;
  };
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

  /** What a record looks like with these properties. */
  const shown = (type: string, id: string, names: string[]) => ({
    id,
    properties: Object.fromEntries(names.map((n) => [n, records.get(`${type}/${id}`)?.[n] ?? null])),
  });
  const idsOf = (type: string) =>
    [...records.keys()]
      .filter((key) => key.startsWith(`${type}/`))
      .map((key) => key.slice(type.length + 1))
      .sort((a, b) => Number(a) - Number(b));
  const more = (after: string | undefined) => (after ? { paging: { next: { after } } } : {});
  function list(type: string, query: URLSearchParams): Said {
    const [limit, after] = [Number(query.get('limit') ?? 10), Number(query.get('after') ?? 0)];
    if (limit > 100) return problem(400, 'VALIDATION_ERROR');
    const ids = idsOf(type).filter((id) => Number(id) > after);
    const page = ids.slice(0, limit);
    const names = query.get('properties')?.split(',') ?? [];
    return [200, { results: page.map((id) => shown(type, id, names)), ...more(ids[limit] && page.at(-1)) }];
  }
  function search(type: string, body: string): Said {
    const { filterGroups, sorts, properties, limit = 10, after = '0' } = JSON.parse(body);
    if (body.length > 3000 || limit > 200 || Number(after) + limit > 10_000) return problem(400, 'VALIDATION_ERROR');
    const value = (id: string, name: string) => {
      const said = records.get(`${type}/${id}`)?.[name] ?? '';
      return name === 'hs_object_id' ? Number(id) : name.endsWith('date') ? Date.parse(said) : Number(said);
    };
    type Filter = { propertyName: string; operator: 'GT' | 'GTE' | 'LTE'; value: string };
    const fits = (id: string, { propertyName, operator, value: given }: Filter) => {
      const [its, than] = [value(id, propertyName), Number(given)];
      return operator === 'GT' ? its > than : operator === 'GTE' ? its >= than : its <= than;
    };
    const ids = idsOf(type).filter((id) => (filterGroups[0]?.filters ?? []).every((f: Filter) => fits(id, f)));
    const [{ propertyName: by, direction }] = sorts;
    ids.sort((a, b) => (value(a, by) - value(b, by)) * (direction === 'DESCENDING' ? -1 : 1));
    const until = Number(after) + limit;
    const results = ids.slice(Number(after), until).map((id) => shown(type, id, properties));
    return [200, { total: ids.length, results, ...more(ids[until] && String(until)) }];
  }
  function linked(from: string, to: string, body: string): Said {
    const { inputs } = JSON.parse(body) as { inputs: { id: string }[] };
    if (inputs.length > 1000) return problem(400, 'VALIDATION_ERROR');
    const results = inputs.flatMap(({ id }) => {
      const found = links.get(`${from}/${id} ${to}`);
      const kinds = (label: string | null) => [{ category: 'HUBSPOT_DEFINED', typeId: 1, label }];
      return found
        ? [
            {
              from: { id },
              to: found.map((o, i) => ({ toObjectId: Number(o), associationTypes: kinds(i ? null : 'Primary') })),
            },
          ]
        : [];
    });
    return [200, { status: 'COMPLETE', results }];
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
    const [, kind = '', how] =
      new RegExp(`/crm/objects/${VERSION}/([\\w-]+)(/search|/batch/read)?$`).exec(url.pathname) ?? [];
    if (PROPERTIES[kind]) {
      if (method === 'GET' && !how) return list(kind, url.searchParams);
      if (how === '/search') return tooMany(portal) ? problem(429, 'RATE_LIMITS') : search(kind, body);
      const { inputs, properties } = JSON.parse(body) as { inputs: { id: string }[]; properties: string[] };
      if (inputs.length > 100) return problem(400, 'VALIDATION_ERROR');
      const there = inputs.filter(({ id }) => records.has(`${kind}/${id}`));
      const results = there.map(({ id }) => shown(kind, id, properties));
      // It says so when some are missing, and gives the others all the same
      return [there.length < inputs.length ? 207 : 200, { status: 'COMPLETE', results }];
    }
    const [, from = '', to = ''] =
      new RegExp(`^POST /crm/associations/${VERSION}/([\\w-]+)/([\\w-]+)/batch/read$`).exec(what) ?? [];
    if (from) return linked(from, to, body);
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
      Object.assign(record, properties, { [changedIn(id.split('/')[0] ?? '')]: new Date().toISOString() });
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
