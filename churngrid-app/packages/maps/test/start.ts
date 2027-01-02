/** A question, its sources and its map, on top of what the tests of sources start. */
import type { DataMap } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { firstQuestion } from '@churngrid/settings';
import { handlers } from '@churngrid/sources';
import { stopIfFails } from '@churngrid/testing';
import { expect } from 'vitest';
import {
  everything,
  looked,
  type Started,
  send,
  settled,
  somebody,
  start,
  type Workspace,
} from '../../sources/test/start.ts';
import { copied, type MapPage, Maps, matching } from '../src/index.ts';

/** `more` is for a package that has something to do once a map is saved. */
export async function startMaps(
  more = async ({ parts }: Started) => ({
    all: { ...handlers(parts, copied), ...matching(parts) },
    saved: async (_: Tx, _who: Workspace, _goal: string) => {},
  }),
) {
  const s = await start();
  const { all, saved } = await stopIfFails([s], () => more(s));
  const maps = new Maps(s.parts, s.copies, saved);
  const worker = s.work(all);
  return {
    s,
    maps,
    worker,
    ...helpers(s, maps),
    stop: async () => {
      try {
        await worker.stop();
      } finally {
        await s.stop();
      }
    },
  };
}
export const csv = (head: string[], rows: unknown[][]) =>
  Buffer.from(
    [head, ...rows].map((r) => r.map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\n'),
  );
const helpers = (s: Started, maps: Maps) => {
  /** `there` is for a workspace that was made before. */
  async function newcomer(there?: Workspace): Promise<{ who: Workspace; goal: string }> {
    const who = there ?? (await somebody(s.t.db));
    return { who, goal: await s.t.db.withTenant(who, (tx) => firstQuestion(tx, who)) };
  }
  const add = (who: Workspace, name: string, head: string[], rows: unknown[][]) =>
    addFile(who, name, `${name}.csv`, csv(head, rows));
  async function addFile(who: Workspace, name: string, file: string, bytes: Buffer) {
    const upload = await send(s, who, file, bytes);
    const { id } = await s.sources.add(who, { upload, name, tables: everything(await looked(s, who, upload)) });
    const page = await settled(s, who, id);
    expect(page.status).toBe('ok');
    return { source: id, table: page.tables[0]?.id ?? '', tables: page.tables };
  }
  /** The page once nothing is being counted any more. */
  async function ready(who: Workspace): Promise<MapPage & { map: DataMap }> {
    await expect.poll(async () => (await maps.page(who)).working, { timeout: 30_000, interval: 100 }).toBeNull();
    const page = await maps.page(who);
    if (!page.map) throw new Error('There is no map');
    return { ...page, map: page.map };
  }
  /** As the page of names sends it with each decision. */
  const naming = async (who: Workspace, goal: string, table: string) => ({
    goal,
    table,
    about: (await maps.names(who, { table, state: 'wait', page: 0 })).about,
  });
  return { newcomer, add, addFile, ready, naming };
};

export const COLUMNS = ['Client ID', 'Company Name', 'Accounts Ref', 'Client Since', 'Monthly Fee', 'Leaving Date'];
const word = (n: number) =>
  ['Alder', 'Birch', 'Cedar', 'Dove', 'Elm', 'Fern', 'Gorse', 'Hazel', 'Iris', 'Juniper'][n % 10];
const client = (n: number) => [
  `C-${1000 + n}`,
  `${word(n)}${word(Math.floor(n / 10))?.toLowerCase()} Ltd`,
  `ACC${500 + n}`,
  `2024-01-${String(1 + (n % 28)).padStart(2, '0')}`,
  100 + n,
  n % 5 === 0 ? '2025-06-01' : null,
];
export const clients = Array.from({ length: 60 }, (_, n) => client(n));
export const calls = [
  ...Array.from({ length: 40 }, (_, n) => [
    `2025-02-${String(1 + (n % 28)).padStart(2, '0')}`,
    String(client(n)[1]).toUpperCase(),
    'a',
  ]),
  ['2025-02-01', 'Alderalder Limited', 'b'],
  ['2025-02-01', 'Birchalderr', 'c'],
  ['2025-02-01', 'Zzyzx Quarry', 'd'],
];
