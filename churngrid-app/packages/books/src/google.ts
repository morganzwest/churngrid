import { z } from 'zod';
import { BooksError, FILE, type Read } from './call.ts';
import type { Service } from './service.ts';

/** Written by Google's public documentation (docs/GOOGLE-SHEETS.md). Nothing here has met the real service yet. */
const DRIVE = 'https://www.googleapis.com/drive/v3';
const TOKENS = 'https://oauth2.googleapis.com/token';
const END = 'https://oauth2.googleapis.com/revoke';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const WORKBOOK = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const File = z.object({ name: z.string(), mimeType: z.string(), trashed: z.boolean().optional() });
const About = z.object({ user: z.object({ permissionId: z.string().regex(/^[\w-]{1,100}$/) }) });
// Without the last of these, Google says that a sheet in a shared drive does not exist
const about = (read: Read, id: string) =>
  read(`${DRIVE}/files/${id}?fields=name,mimeType,trashed&supportsAllDrives=true`, File);

/** One sheet, which somebody chooses at Google while they approve ChurnGrid (FR-178). */
export interface Sheets extends Service {
  /** All of it at one moment, as a workbook. Dates stay dates in it, whatever they look like in the sheet. */
  workbook(read: Read, id: string): Promise<Uint8Array>;
}
export const sheets: Sheets = {
  host: 'www.googleapis.com',
  approval(app, back, state) {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const asked = {
      client_id: app.id,
      redirect_uri: back,
      response_type: 'code',
      // Only what somebody chooses, and nothing else in their Drive. Google has none that only reads one file, so what
      // keeps ChurnGrid from writing is ChurnGrid
      scope: 'https://www.googleapis.com/auth/drive.file',
      // Without these two there is nothing to make a copy with at night
      access_type: 'offline',
      prompt: 'consent',
      trigger_onepick: 'true',
      mimetypes: SHEET,
      state,
    };
    for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, value);
    return url.href;
  },
  exchange: (line, app, code, back) =>
    line.tokens(TOKENS, app, { grant_type: 'authorization_code', code, redirect_uri: back }, 'form'),
  renew: (line, app, refresh) =>
    line.tokens(TOKENS, app, { grant_type: 'refresh_token', refresh_token: refresh }, 'form'),

  /** The sheet comes back with the code. Several are separated by commas. */
  async company(read, _, named = '') {
    if (!/^[\w-]{1,200}$/.test(named)) return null;
    const { name, mimeType, trashed } = await about(read, named);
    if (mimeType !== SHEET || trashed) return null;
    const { user } = await read(`${DRIVE}/about?fields=user(permissionId)`, About);
    return { id: named, name: name.trim() || 'Google sheet', account: user.permissionId };
  },
  still: async (read, id) => !(await about(read, id)).trashed,
  async workbook(read, id) {
    // Google may go on giving out what somebody has thrown away
    if ((await about(read, id)).trashed) throw new BooksError('denied');
    return read(`${DRIVE}/files/${id}/export?mimeType=${encodeURIComponent(WORKBOOK)}`, FILE, { accept: '*/*' });
  },

  /** This ends every approval of the same person, so it is not for one that led to no sheet. */
  async end(line, _, { refresh }, _read, id) {
    if (!id) return;
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    const body = new URLSearchParams({ token: refresh }).toString();
    await line.end({ method: 'POST', url: END, headers, body });
  },
};
