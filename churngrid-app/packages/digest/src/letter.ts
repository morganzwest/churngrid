import {
  type Bands,
  chanceOf,
  type DigestSettings,
  factValue,
  pounds,
  type Question,
  untested,
} from '@churngrid/contract';
import type { Band, Reason } from '@churngrid/scores';
import { same } from './people.ts';

/** One record in the email. */
export interface Listed {
  id: string;
  name: string;
  chance: number;
  band: Band;
  /** What it was in the scores that `Letter.before` is the day of. */
  was: number | null;
  value: number | null;
  reasons: Reason[];
}
export interface Letter {
  /** Whoever gets it, and the account managers whose lists they get. */
  to: string;
  managers: string[];
  workspace: string;
  question: Question;
  settings: Pick<DigestSettings, 'band' | 'names'>;
  bands: Bands;
  /** The day of the scores, and the one that they are compared with, if there is one. */
  day: string;
  before: string | null;
  horizon: number;
  /** The version that made the scores, and whether anybody could test it (FR-183). */
  version: number;
  tested: boolean;
  rows: Listed[];
  /** How many there are in all, with what they put at risk, and for how many nobody knows that. */
  found: number;
  value: number | null;
  unvalued: number;
  test: boolean;
  /** Where ChurnGrid is, and the page of the records in it. */
  address: string;
  page: string;
}

/** Characters that end a line, are not shown, or turn round what comes after them. */
const UNSEEN = /[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu;
const BREAKS = /[\s\p{Cc}\p{Zl}\p{Zp}]+/gu;
/**
 * Text out of somebody's data, as text only (SEC-26): on one line, no longer than there is room for, and nothing in it
 * that a mail program would make a link of. A space without any width after each dot keeps it from that.
 */
export function plain(text: string, most = 80): string {
  const line = [...text.replace(BREAKS, ' ').replace(UNSEEN, '').trim()];
  const short =
    line.length > most
      ? `${line
          .slice(0, most - 1)
          .join('')
          .trimEnd()}…`
      : line.join('');
  return short.replace(/[.:/\\@．。｡：／＠․﹒﹕](?=\S)/g, (at) => `${at}\u200B`);
}

const day = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const BANDS = { medium: 'at medium or high risk', high: 'at high risk', all: 'scored' };
const figure = (n: number) => n.toLocaleString('en-GB');
const listed = new Intl.ListFormat('en-GB');
const either = new Intl.ListFormat('en-GB', { type: 'disjunction' });

/** The whole email. It is made as it is sent or shown, and never kept (FR-159). */
export function write(o: Letter): { subject: string; text: string } {
  const { question, rows, found, value, unvalued, settings } = o;
  const [noun, nouns] = [plain(question.noun), plain(question.nouns)];
  const some = (n: number) => `${figure(n)} ${n === 1 ? noun : nouns}`;
  const all = settings.band === 'all';
  const managers = listed.format(o.managers.map((m) => plain(m)));
  const theirs = o.managers.some((m) => same(m) !== same(o.to));
  const whose = theirs ? `the ${nouns} of ${managers}` : `your ${nouns}`;
  const about = `ChurnGrid works out from the data of ${plain(o.workspace)} which ${nouns} may ${plain(question.will)}.`;
  const parts = [`Hello ${plain(o.to)},`];
  const caution = o.tested ? [] : [untested([o.version], { nouns, past: plain(question.past) })];
  if (found === 0)
    parts.push(`${about} None of ${whose} are ${BANDS[settings.band]}. Scored on ${day(o.day)}.`, ...caution);
  else {
    const start = rows.length > 1 ? 'Start with the first one below.' : '';
    parts.push(
      [
        about,
        all
          ? `It scored ${figure(found)} of ${whose}.`
          : `${figure(found)} of ${whose} ${found === 1 ? 'is' : 'are'} ${BANDS[settings.band]}.`,
        start,
      ]
        .join(' ')
        .trimEnd(),
    );
    const worth =
      value === null
        ? ''
        : `${found === 1 ? 'It puts' : 'Together they put'} ${pounds(value)} at risk: the chance to ${plain(question.will)}, times what ${
            found === 1 ? 'the' : 'each'
          } contract is worth. ${unvalued > 0 ? `For ${some(unvalued)} that is not known. ` : ''}`;
    parts.push(`${worth}Scored on ${day(o.day)}.`, ...caution);
    parts.push(...rows.map((row, i) => entry(o, row, `${i + 1}. `)));
    if (rows.length < found)
      parts.push(
        `And ${figure(found - rows.length)} more. To see them, open ChurnGrid and choose ${either.format(o.managers.map((m) => plain(m)))} under Filter.`,
      );
  }
  parts.push(
    `Open ChurnGrid:\n${o.address}/${o.page}`,
    `The link only works after signing in. ${
      found > 0 ? `This email is about ${nouns}, so think before you forward it. ` : ''
    }To stop it, open Your account:\n${o.address}/account#emails`,
  );
  const most = `The ${rows.length === 1 ? noun : some(rows.length)} most at risk this week`;
  const subject = found === 0 ? `No ${nouns} to look at this week` : all ? most : `${some(found)} to look at this week`;
  return { subject: `${o.test ? 'Test: ' : ''}${subject}`, text: `${parts.join('\n\n')}\n\nChurnGrid\n` };
}

function entry(o: Letter, row: Listed, start: string): string {
  const [now, was] = [chanceOf(row.chance, o.bands), row.was === null ? null : chanceOf(row.was, o.bands)];
  const lines = [
    o.settings.names ? plain(row.name) : plain(row.id),
    `${now} chance to ${plain(o.question.will)} within ${o.horizon} days, ${row.band} risk`,
  ];
  if (o.before !== null)
    lines.push(
      row.was === null
        ? `New since ${day(o.before)}`
        : was === now
          ? `No change since ${day(o.before)}`
          : `${row.chance > row.was ? 'Up' : 'Down'} from ${was} on ${day(o.before)}`,
    );
  if (row.value !== null) lines.push(`${pounds(row.value)} at risk`);
  const why = row.reasons
    .filter((r) => r.points >= 0.5)
    .slice(0, 2)
    .map((r) => `${plain(r.label)}: ${plain(factValue(r, r.value), 60)}`);
  lines.push(why.length > 0 ? `Raised most by ${why.join('; ')}` : 'Nothing raised it much');
  return start + lines.join(`\n${' '.repeat(start.length)}`);
}
