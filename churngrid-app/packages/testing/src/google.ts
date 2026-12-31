import { randomBytes, randomInt } from 'node:crypto';
import { startTokens, turns } from './approving.ts';
import { type Said, startStandIn } from './stand-in.ts';
import { makeWorkbook, type Sheet } from './workbook.ts';

/*
 * A stand-in for Google, on this machine only. It behaves as the public documentation says (docs/GOOGLE-SHEETS.md).
 * Nothing here has met the real one, and every person, sheet and client in it is made up.
 */

export interface MadeUpSheet {
  id: string;
  name: string;
  tabs: Sheet[];
  trashed?: boolean;
  mimeType?: string;
  /** In a shared drive, which only those find who say that they know about such drives. */
  shared?: boolean;
}
/** The clients of a small firm and their tickets, as people keep them: a title above the headings, and real dates. */
export function madeUpSheet(clients = 40, name = 'Harbour client list (made up)'): MadeUpSheet {
  const day = (i: number) => new Date(Date.UTC(2024, 0, 1 + 7 * i));
  return {
    id: `made-up-${randomBytes(15).toString('hex')}`,
    name,
    tabs: [
      {
        name: 'Clients',
        rows: [
          ['Client ID', 'Client', 'Signed on', 'Monthly fee', 'Status'],
          ...Array.from({ length: clients }, (_, i) => [
            ...[`C-${1001 + i}`, `Client ${i + 1} Ltd`, day(i), 100 + i, i % 9 === 0 ? 'Left' : 'Active'],
          ]),
        ],
      },
      {
        name: 'Tickets',
        rows: [
          ['Ticket', 'Client ID', 'Opened', 'Hours'],
          ...Array.from({ length: 3 * clients }, (_, i) => [
            ...[`T-${5001 + i}`, `C-${1001 + (i % clients)}`, day(i % 100), 1 + (i % 7)],
          ]),
        ],
      },
    ],
  };
}

const no = (status: number, reason: string): Said => ({
  status,
  body: { error: { errors: [{ domain: 'global', reason, message: 'Made up' }], code: status, message: 'Made up' } },
});

export async function startGoogle() {
  /** What ChurnGrid may open, by the account of whoever chose it. */
  const opened = new Map<string, Set<string>>();
  const google = Object.assign(turns(), {
    files: new Map<string, MadeUpSheet>(),
    /** The account of whoever approves next, and what they choose. */
    person: String(randomInt(10 ** 12, 10 ** 13)),
    chosen: [madeUpSheet()],
    /** What it says when somebody asks too often. */
    limit: 'userRateLimitExceeded',
    /** The largest file it gives out. */
    most: 10 * 1024 * 1024,
    approve(): { code: string; company?: string } {
      const { person, chosen, files } = google;
      for (const sheet of chosen) {
        files.set(sheet.id, sheet);
        opened.set(person, (opened.get(person) ?? new Set()).add(sheet.id));
      }
      const code = tokens.code(person);
      return chosen.length ? { code, company: chosen.map((s) => s.id).join(',') } : { code };
    },
    /** Somebody takes ChurnGrid out of their account, over there. Everybody does, without one. */
    withdraw(person?: string) {
      for (const one of person ? [person] : [...opened.keys()]) end(one);
    },
    /** Nobody used the approval for six months. */
    forget: () => tokens.refreshes.clear(),
  });
  const tokens = await startTokens<string>(google, {
    ...{ host: 'oauth2.googleapis.com', path: '/token', app: 'form', keeps: true },
  });
  /** Google ends everything that one account has approved for this app, and not only what this token opened. */
  const end = (person: string) => {
    opened.delete(person);
    for (const [token, of] of tokens.refreshes) if (of === person) tokens.refreshes.delete(token);
    for (const [token, { grant }] of tokens.accesses) if (grant === person) tokens.accesses.delete(token);
  };
  tokens.also('/revoke', (form) => {
    const person = tokens.refreshes.get(form.get('token') ?? '');
    if (!person) return { status: 400, body: { error: 'invalid_token' } };
    end(person);
    return { status: 200, body: {} };
  });
  const api = await startStandIn('www.googleapis.com', (asked) => {
    const { method, url } = asked;
    google.asked.push(`${method} ${url.pathname}${url.search}`);
    if (google.fault !== undefined) return google.fault ? { status: google.fault } : undefined;
    const person = tokens.opens(asked);
    if (!person) return no(401, 'authError');
    if (method !== 'GET') {
      google.written.push(`${method} ${url.pathname}`);
      return { status: 200, body: {} };
    }
    if (google.allows-- <= 0) {
      google.allows = Number.POSITIVE_INFINITY;
      return { ...no(403, google.limit), headers: { 'retry-after': String(google.pause) } };
    }
    if (url.pathname === '/drive/v3/about') return { status: 200, body: { user: { permissionId: person } } };
    const [, id = '', action] = /^\/drive\/v3\/files\/([\w-]+)(\/export)?$/.exec(url.pathname) ?? [];
    const sheet = opened.get(person)?.has(id) ? google.files.get(id) : undefined;
    const everywhere = action || url.searchParams.get('supportsAllDrives') === 'true';
    if (!sheet || (sheet.shared && !everywhere)) return no(404, 'notFound');
    const { name, trashed = false, mimeType = 'application/vnd.google-apps.spreadsheet' } = sheet;
    if (!action) return { status: 200, body: { name, mimeType, trashed } };
    const body = makeWorkbook(sheet.tabs);
    if (body.length > google.most) return no(403, 'exportSizeLimitExceeded');
    return { status: 200, headers: { 'content-type': url.searchParams.get('mimeType') ?? '' }, body };
  });
  return Object.assign(google, {
    ca: `${tokens.service.ca}\n${api.ca}`,
    services: [tokens.service, api],
    stop: async () => void (await Promise.all([tokens.service.stop(), api.stop()])),
  });
}

/** A stand-in for any server that gives a file to whoever has the link. A redirect is an answer like any other. */
export async function startLinks(host = 'files.harbour.example') {
  const files = new Map<string, Said>();
  const asked: { path: string; headers: Record<string, string> }[] = [];
  const server = await startStandIn(host, ({ url, headers }) => {
    asked.push({ path: url.pathname, headers });
    return files.get(url.pathname) ?? { status: 404 };
  });
  return Object.assign(server, { files, asked });
}
