'use client';
import {
  type ActionKind,
  type ActionOutcome,
  actionName,
  type Bands,
  chanceOf,
  percent,
  type Question,
  type Value,
} from '@churngrid/contract';
import { Badge, Button, Card, Dropdown, Empty, LaneChart, Message } from '@churngrid/ui';
import { Calendar } from '@churngrid/ui/icons';
import { useState } from 'react';
import { cameOf } from '../../../../../lib/actions.tsx';
import { useAt } from '../../../../../lib/add-file.tsx';
import { Moment } from '../../../../../lib/frame.tsx';
import { useLive } from '../../../../../lib/live.ts';
import { breaksIn, capital } from '../../../../../lib/scores.tsx';
import { many } from '../../../../../lib/sources.ts';
import { day, month, shortDay } from '../../../../../lib/time.ts';

/** What the API says about one client over time. */
type Happened = { day: string } & (
  | { kind: 'row'; table: string; values: { column: string; value: Value }[]; more: number }
  | { kind: 'score'; chance: number; version: number; since: string; days: number }
  | { kind: 'action'; action: ActionKind; note: string; person: string; outcome: ActionOutcome | null }
  | { kind: 'contract'; what: 'started' | 'renewed' | 'renews' | 'left' | 'leaves' }
);
interface TimelinePage {
  today: string;
  past: Happened[];
  coming: Happened[];
  scores: { day: string; chance: number; version: number }[];
  tables: { table: string; name: string; byName: boolean; cut: boolean; blank: number }[];
  undated: string[];
  rowsKept: boolean;
}
/** Which line of the chart, and which choice of the filter, something belongs to. */
const laneOf = (e: Happened) => (e.kind === 'row' ? e.table : e.kind);
const AT_ONCE = 30;

export function Timeline({ id, question, bands }: { id: string; question: Question; bands: Bands }) {
  const { page, problem } = useLive<TimelinePage>(`${useAt()}/clients/timeline?record=${encodeURIComponent(id)}`);
  const [kind, setKind] = useState('');
  const [most, setMost] = useState(AT_ONCE);
  const [soon, setSoon] = useState(AT_ONCE);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { today, tables, scores } = page;
  // Of the same month a year ago, from its first day
  const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4, 7)}-01`;
  const recent = scores.filter((s) => s.day >= from);
  const lanes = [
    ...tables.map((t) => ({ id: t.table, name: t.name })),
    { id: 'action', name: 'Actions' },
    { id: 'contract', name: 'Contract' },
  ];
  const ofKind = (e: Happened) => !kind || laneOf(e) === kind;
  const wanted = page.past.filter(ofKind);
  const coming = page.coming.filter(ofKind);
  const shown = wanted.slice(0, most);
  const months = [...new Set(shown.map((e) => e.day.slice(0, 7)))];
  const kinds = [{ value: 'score', label: 'Scores' }, ...lanes.map((l) => ({ value: l.id, label: l.name }))].filter(
    (k) => [...page.past, ...page.coming].some((e) => laneOf(e) === k.value),
  );
  const some = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const cut = tables.filter((t) => t.cut).map((t) => t.name);
  const blank = tables.reduce((sum, t) => sum + t.blank, 0);
  return (
    <div className="stack">
      <Card
        title="The last 12 months at a glance"
        about="Look for trouble gathering before the score moves. Point at a mark, or touch it, for its day. A score of high risk is red."
      >
        <LaneChart
          label={`What happened with this ${question.noun} in the last 12 months`}
          from={from}
          to={today}
          line={{
            name: 'Score',
            points: recent.map((s) => ({ day: s.day, value: s.chance })),
            breaks: breaksIn(recent),
            limit: { name: `High ${percent(bands.high)}`, value: bands.high },
            write: (v) => chanceOf(v, bands),
          }}
          lanes={lanes.map(({ id, name }) => {
            const days = new Map<string, number>();
            for (const e of page.past)
              if (laneOf(e) === id && e.day >= from) days.set(e.day, (days.get(e.day) ?? 0) + 1);
            return { name, marks: [...days].map(([day, count]) => ({ day, count })) };
          })}
        />
      </Card>
      <div className="cols main-side side-first">
        <Card title="Coming up" flush>
          {coming.length === 0 ? (
            <Empty icon={Calendar} title={kind ? 'Nothing of this kind' : 'Nothing planned'}>
              Renewals, open actions and rows with a later date show here.
            </Empty>
          ) : (
            <ul className="list">
              {coming.slice(0, soon).map((e, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two rows of one day can be the same in everything
                <li key={`${e.day} ${i}`}>
                  <div className="grow">
                    <What {...{ e, question, bands, tables }} />
                  </div>
                  <div className="right small nowrap">
                    {day(e.day)}
                    <div className="muted">{until(e.day, today)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {coming.length > soon && (
            <div className="inset">
              <Button onClick={() => setSoon(soon + AT_ONCE)}>
                Show {Math.min(AT_ONCE, coming.length - soon)} more
              </Button>
            </div>
          )}
        </Card>
        <Card
          title="Everything that happened"
          about={
            kind
              ? `${many(wanted.length, 'entry', 'entries')} of this kind.`
              : `${many(wanted.length, 'entry', 'entries')}, the newest first.`
          }
          actions={
            kinds.length > 1 && (
              <Dropdown
                label="Kind"
                value={kind}
                onChange={(to) => {
                  setKind(to);
                  setMost(AT_ONCE);
                  setSoon(AT_ONCE);
                }}
                options={[{ value: '', label: 'Every kind' }, ...kinds]}
              />
            )
          }
        >
          <div className="stack">
            {!page.rowsKept && (
              <Message tone="info">
                The rows of the source are kept for the last scoring run only, and this {question.noun} was not in it.
                Only scores and actions are shown.
              </Message>
            )}
            {months.map((m) => (
              <section key={m} className="stack sm">
                <h3>{month(`${m}-01`)}</h3>
                <ul className="list plain">
                  {shown
                    .filter((e) => e.day.startsWith(m))
                    .map((e, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: two rows of one day can be the same in everything
                      <li key={`${e.day} ${i}`}>
                        <span className="when nowrap muted small">{shortDay(e.day)}</span>
                        <div className="grow">
                          <What {...{ e, question, bands, tables }} />
                        </div>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
            {wanted.length > most && (
              <div>
                <Button onClick={() => setMost(most + AT_ONCE)}>
                  Show {Math.min(AT_ONCE, wanted.length - most)} more
                </Button>
              </div>
            )}
            {(page.undated.length > 0 || cut.length > 0 || blank > 0) && (
              <p className="muted small">
                {[
                  page.undated.length > 0 &&
                    `${some(page.undated)} ${page.undated.length === 1 ? 'has' : 'have'} no date in the data map, so nothing of ${page.undated.length === 1 ? 'it' : 'them'} is shown here.`,
                  cut.length > 0 && `Of ${some(cut)} only the newest rows are shown, because there are very many.`,
                  blank > 0 &&
                    `${many(blank, 'row has', 'rows have')} no day, and ${blank === 1 ? 'is' : 'are'} left out.`,
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
function until(then: string, today: string) {
  const days = Math.round((Date.parse(then) - Date.parse(today)) / 86_400_000);
  return days === 0 ? 'Today' : days < 0 ? `${many(-days, 'day')} late` : `In ${many(days, 'day')}`;
}

/** The day of leaving is what the question asks for, and may have nothing to do with a contract. */
const CONTRACT = {
  started: 'Contract started',
  renewed: 'Contract renewed',
  renews: 'Contract renews',
};
function What(props: { e: Happened; question: Question; bands: Bands; tables: TimelinePage['tables'] }) {
  const { e, question, bands, tables } = props;
  if (e.kind === 'contract')
    return (
      <>
        <strong>
          {e.what === 'left'
            ? capital(question.past)
            : e.what === 'leaves'
              ? `Expected to ${question.will}`
              : CONTRACT[e.what]}
        </strong>
        {(e.what === 'renewed' || e.what === 'renews') && (
          <div className="muted small">By its start and length in your data</div>
        )}
      </>
    );
  if (e.kind === 'score')
    return (
      <>
        <strong>Scored {chanceOf(e.chance, bands).toLowerCase()}</strong>{' '}
        {e.chance >= bands.high && <Badge tone="bad">High risk</Badge>}
        <div className="muted small">
          By version {e.version}
          {e.days > 1 && `, the same on ${e.days} days since ${shortDay(e.since)}`}
        </div>
      </>
    );
  if (e.kind === 'action')
    return (
      <>
        <strong>{actionName(e.action, question.noun)}</strong>
        <div className="muted small wraps">
          {[e.outcome ? `Done by ${e.person}. ${cameOf(question)[e.outcome]}` : `Action of ${e.person}`, e.note]
            .filter(Boolean)
            .join('. ')}
        </div>
      </>
    );
  const table = tables.find((t) => t.table === e.table);
  return (
    <>
      <strong>{table?.name}</strong> {table?.byName && <Badge>Matched by name</Badge>}
      <div className="muted small wraps">
        {e.values.map((v) => `${v.column}: ${written(v.value)}`).join(', ')}
        {e.more > 0 && ` and ${many(e.more, 'more column')}`}
      </div>
    </>
  );
}
const written = (value: Value) =>
  typeof value === 'boolean'
    ? value
      ? 'Yes'
      : 'No'
    : /^\d{4}-\d\d-\d\d$/.test(String(value))
      ? day(String(value))
      : String(value);
