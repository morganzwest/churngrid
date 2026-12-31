/** Everything that is said to Google, against a stand-in and through a real guard. */
import { madeUpSheet, startGoogle } from '@churngrid/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { sheets } from '../src/google.ts';
import { BACK, begin, problem } from './start.ts';

const o = begin(sheets, startGoogle);
afterEach(() => {
  o.there.chosen = [madeUpSheet()];
  o.there.most = 10 * 1024 * 1024;
});
const connected = async () => {
  const { company } = await o.approve();
  const found = await sheets.company(o.read(), o.tokens, company);
  if (!found) throw new Error('No sheet');
  return found;
};

describe('approving', () => {
  it('asks for chosen files only, and has one sheet chosen', () => {
    const { origin, pathname, searchParams } = new URL(sheets.approval(o.there.app, BACK, 'a state'));
    expect(origin + pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(searchParams)).toEqual({
      client_id: o.there.app.id,
      redirect_uri: BACK,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.file',
      access_type: 'offline',
      prompt: 'consent',
      trigger_onepick: 'true',
      mimetypes: 'application/vnd.google-apps.spreadsheet',
      state: 'a state',
    });
  });

  it('knows the sheet and whose approval it is, and guesses at nothing', async () => {
    const [sheet] = o.there.chosen;
    expect(await connected()).toEqual({ id: sheet?.id, name: sheet?.name, account: o.there.person });
    const chosen = async (...some: ReturnType<typeof madeUpSheet>[]) => {
      o.there.chosen = some;
      const { company } = await o.approve();
      return sheets.company(o.read(), o.tokens, company);
    };
    expect(await chosen()).toBeNull();
    expect(await chosen(madeUpSheet(), madeUpSheet())).toBeNull();
    expect(await chosen({ ...madeUpSheet(), mimeType: 'application/pdf' })).toBeNull();
    expect(await chosen({ ...madeUpSheet(), trashed: true })).toBeNull();
    // Changed on the way back, to one that this person did not choose or to another address altogether
    expect(await problem(sheets.company(o.read(), o.tokens, 'made-up-somebody-elses'))).toBe('denied');
    const asked = o.there.asked.length;
    expect(await sheets.company(o.read(), o.tokens, '../about')).toBeNull();
    expect(o.there.asked).toHaveLength(asked);
  });

  it('finds a sheet in a shared drive too', async () => {
    o.there.chosen = [{ ...madeUpSheet(), shared: true }];
    const { id } = await connected();
    expect(await sheets.still(o.read(), id)).toBe(true);
    expect((await sheets.workbook(o.read(), id)).length).toBeGreaterThan(1000);
  });

  it('goes on with the token from before, because Google gives no other', async () => {
    const { id } = await connected();
    const { refresh, access } = o.tokens;
    o.tokens = await sheets.renew(o.line, o.there.app, refresh);
    expect(o.tokens.refresh).toBe(refresh);
    expect(o.tokens.access).not.toBe(access);
    expect(await sheets.still(o.read(), id)).toBe(true);
    o.there.forget();
    expect(await problem(sheets.renew(o.line, o.there.app, refresh))).toBe('ended');
  });

  it('notices a sheet that was deleted, or that is no longer shared', async () => {
    const { id } = await connected();
    Object.assign(o.there.files.get(id) ?? {}, { trashed: true });
    expect(await sheets.still(o.read(), id)).toBe(false);
    // Google would still give it out
    expect(await problem(sheets.workbook(o.read(), id))).toBe('denied');
    o.there.files.delete(id);
    expect(await problem(sheets.still(o.read(), id))).toBe('denied');
  });

  it('gives an approval back, but not for somebody who chose no sheet', async () => {
    const { id } = await connected();
    // Theirs may have others that are in use
    await sheets.end(o.line, o.there.app, o.tokens, o.read(), '');
    expect(await sheets.still(o.read(), id)).toBe(true);
    await sheets.end(o.line, o.there.app, o.tokens, o.read(), id);
    expect(await problem(sheets.still(o.read(), id))).toBe('ended');
  });
});

describe('a sheet', () => {
  it('comes whole, as the bytes of a workbook', async () => {
    const { id } = await connected();
    const bytes = Buffer.from(await sheets.workbook(o.read(), id));
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04'));
    expect(bytes.subarray(-22, -18)).toEqual(Buffer.from('PK\x05\x06'));
    expect(o.there.written).toEqual([]);
  });

  it('is waited for when Google asks for a pause, with the same number as for a no', async () => {
    const { id } = await connected();
    o.there.allows = 0;
    expect((await sheets.workbook(o.read(o.job), id)).length).toBeGreaterThan(1000);
    o.there.allows = 0;
    expect(await problem(sheets.workbook(o.read(), id))).toBe('busy');
  });

  it('is not waited for when the limit is one for the whole day', async () => {
    const { id } = await connected();
    Object.assign(o.there, { allows: 0, limit: 'dailyLimitExceeded' });
    expect(await problem(sheets.workbook(o.read(o.job), id))).toBe('busy');
    o.there.limit = 'userRateLimitExceeded';
  });

  it('is refused when it is larger than Google gives out', async () => {
    const { id } = await connected();
    o.there.most = 100;
    expect(await problem(sheets.workbook(o.read(), id))).toBe('too-many');
  });
});

it('never lets a call out that would write in a sheet or in Drive', async () => {
  const headers = { authorization: `Bearer ${o.tokens.access}` };
  const calls = [
    'POST https://www.googleapis.com/upload/drive/v3/files',
    'PATCH https://www.googleapis.com/drive/v3/files/made-up',
    'DELETE https://www.googleapis.com/drive/v3/files/made-up',
    'POST https://drive.googleapis.com/v3/files',
    'POST https://content-sheets.googleapis.com/v4/spreadsheets/made-up:batchUpdate',
    'POST https://docs.googleapis.com/v1/documents/made-up:batchUpdate',
    'PUT https://sheets.googleapis.com/v4/spreadsheets/made-up/values/A1',
    'POST https://sheets.googleapis.com./v4/spreadsheets/made-up:batchUpdate',
    'POST https://oauth2.googleapis.com/tokeninfo',
  ];
  for (const call of calls) {
    const [method = '', url = ''] = call.split(' ');
    await expect(o.outside.send({ org: null, job: null }, { method, url, headers })).rejects.toMatchObject({
      problem: 'would-write',
    });
  }
  expect(o.there.written).toEqual([]);
});
