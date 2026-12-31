'use client';
import { type ColumnType, type ColumnUse, can, type DataMap, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Message,
  SearchBox,
  Table,
  useToast,
} from '@churngrid/ui';
import { Link as LinkIcon, Recipe, TriangleAlert } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, goTo, Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { Change, MapPage, MapTable } from '../../../../lib/map.ts';
import { Joins } from '../../../../lib/map-joins.tsx';
import { Names } from '../../../../lib/map-names.tsx';
import { Foot, Title, useGuide } from '../../../../lib/setup.tsx';
import { many, number, TYPES } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';
import { Differences, noteFor, SaveVersion, Versions } from '../../../../lib/versions.tsx';

export function Screen() {
  const { me, organisation, to } = useHere();
  const guide = useGuide();
  const at = useAt();
  const say = useToast();
  const { page, setPage, problem, busy, read, doing } = useLive<MapPage>(useOf()('map'));
  /** Asked about while this is what the person saw of the draft. */
  const [asking, setAsking] = useState<{ to: 'save' | 'discard'; seen: string | null }>();
  const [names, setNames] = useState<string>();
  /** An old version that became the draft, because its rows have to be counted before it can be saved. */
  const [restored, setRestored] = useState<number>();
  /** A new suggestion was asked for, and may turn out to be what is saved already. */
  const compare = useRef(false);

  useEffect(() => {
    if (!page || page.working || !compare.current) return;
    compare.current = false;
    if (page.version && !page.draft) say(`The suggestion is the same as version ${page.version.number}.`);
  }, [page, say]);
  const why = can(organisation.role, 'build') ? undefined : whoCan('build');
  // In the setup guide nobody has to ask for the first suggestion
  const [failed, setFailed] = useState('');
  const bare =
    guide && !why && !failed && page && !page.map && !page.gone && page.tables.length > 0 ? page.goal.id : undefined;
  useEffect(() => {
    if (!bare) return;
    ask(`${at}/map/suggest`, { goal: bare, seen: null }, me.token).then(read, async (e) => {
      if (!(e instanceof Refused)) throw e;
      // Somebody else may have asked at the same moment, and then it is there
      await read();
      setFailed(e.message);
    });
  }, [bare, at, me.token, read]);

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { map, version, draft, changed, problems, goal, tables } = page;
  const seen = draft?.at ?? null;
  const send = (path: string, body: object, done?: string) =>
    doing(path, async () => {
      try {
        await ask(`${at}/map/${path}`, { goal: goal.id, ...body }, me.token);
        if (done) say(done);
        if (path === 'suggest') compare.current = true;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
  /** What is being saved belongs to the draft that somebody saves or discards. */
  const unsettled = busy !== '' && busy !== 'count';
  const change = (what: Change) => {
    // What was chosen is shown at once. The answer brings everything that follows from it
    setPage({ ...page, map: map && after(map, what) });
    setRestored(undefined);
    send('change', { change: what });
  };
  const suggest = (main?: string) => {
    if (map && main) setPage({ ...page, map: { ...map, main } });
    send('suggest', { seen, ...(main ? { main } : {}) });
  };
  const main = map && tables.find((t) => t.id === map.main);
  const [first] = Object.values(problems);
  const counting = Object.values(page.joins).some((j) => !j.counted) || page.main?.records === null;
  /** Nothing has been saved yet, so the guide begins again with a new suggestion. */
  const fresh = guide && !version;
  const unsaved = Boolean(map) && (!version || changed.length > 0);
  /** Whether it can be saved. If it cannot, it says why. */
  const settled = () => {
    if (first) {
      say(first, 'bad');
      goTo(document.querySelector('main [aria-invalid=true]'));
    } else if (counting) say('The matches are still being counted. Save the map in a moment.', 'bad');
    return !first && !counting;
  };
  const leaves =
    page.others > 0
      ? `${many(page.others, 'decision')} about names ${page.others === 1 ? 'was' : 'were'} made for another ID or column. This version leaves ${page.others === 1 ? 'it' : 'them'} out.`
      : undefined;
  const suggested = restored ? `Restored from v${restored}` : noteFor(changed, 'First data map');
  const save = async (note: string, seen: string | null) => {
    const { number } = await ask<{ number: number }>(`${at}/map/save`, { goal: goal.id, note, seen }, me.token);
    say(`Data map v${number} saved`);
  };
  const suggestIt = (label: string) => (
    <Button kind="primary" icon={Recipe} why={why} busy={busy === 'suggest'} onClick={() => suggest()}>
      {label}
    </Button>
  );
  return (
    <>
      <Title
        title="Data map"
        actions={
          <>
            {['change', 'join', 'suggest'].includes(busy) && (
              <span className="muted small" role="status">
                {busy === 'suggest' ? 'Reading the columns…' : 'Saving…'}
              </span>
            )}
            {draft && (
              <Button
                why={why}
                busy={busy === 'discard'}
                disabled={unsettled}
                onClick={() => setAsking({ to: 'discard', seen })}
              >
                {fresh ? 'Start again' : 'Discard changes'}
              </Button>
            )}
            {map &&
              (unsaved
                ? !guide && (
                    <Button
                      kind="primary"
                      why={why}
                      disabled={unsettled}
                      onClick={() => settled() && setAsking({ to: 'save', seen })}
                    >
                      {version ? 'Save new version' : 'Save data map'}
                    </Button>
                  )
                : !draft && (
                    <Button icon={Recipe} why={why} busy={busy === 'suggest'} onClick={() => suggest()}>
                      Suggest again
                    </Button>
                  ))}
          </>
        }
      >
        Tells ChurnGrid what your columns mean.
        {version && ` Version ${version.number}, saved ${ago(version.at)} by ${version.person}.`}
        {why && ' You can look at it here, but not change it.'}
      </Title>
      {problem && <Message tone="bad">{problem}</Message>}
      {page.problem && (
        <Message
          tone="bad"
          title="The matches were not counted."
          actions={
            <Button small why={why} busy={busy === 'count'} onClick={() => send('count', {})}>
              Try again
            </Button>
          }
        >
          {page.problem}
        </Message>
      )}
      {bare && <Moment />}
      {failed && !map && (
        <Message tone="bad" title="The columns could not be suggested.">
          {failed}
        </Message>
      )}
      {!map && !bare && (
        <Card>
          {tables.length === 0 ? (
            <Empty
              icon={LinkIcon}
              title="Nothing to map yet"
              actions={
                <Link className="btn primary" href={to('sources')}>
                  See your sources
                </Link>
              }
            >
              Add a source first, and wait until its first copy has been made.
            </Empty>
          ) : (
            <Empty
              icon={LinkIcon}
              title={page.gone ? 'The main table has gone' : 'Say what your columns mean'}
              actions={suggestIt(page.gone ? 'Suggest a new map' : 'Suggest a data map')}
            >
              {page.gone
                ? `The source that held one row for each ${goal.question.noun} was removed.`
                : `ChurnGrid reads the names of the columns and what they hold, and suggests which table lists your ${goal.question.nouns}, how you know which ${goal.question.nouns} ${goal.question.past}, and how the other tables belong to them. ${why ? 'It is checked by a person' : 'You check it'} before anything is used.`}
            </Empty>
          )}
        </Card>
      )}
      {map && main && (
        <>
          <Draft page={page} looking={Boolean(why)} />
          {guide && unsaved && leaves && <Message tone="warn">{leaves}</Message>}
          <Settings page={page} map={map} main={main} why={why} change={change} suggest={suggest} />
          <Joins page={page} why={why} change={change} add={(table) => send('join', { table })} review={setNames} />
          <Uses page={page} map={map} main={main} why={why} change={change} />
        </>
      )}
      {version && !guide && (
        <Versions
          path="map"
          goal={goal.id}
          title="Data map"
          latest={version.number}
          why={why}
          draft={Boolean(draft)}
          restore={async (old) => {
            const { number } = await ask<{ number: number | null }>(
              `${at}/map/restore`,
              { goal: goal.id, number: old, seen },
              me.token,
            );
            setRestored(number === null ? old : undefined);
            say(
              number === null
                ? `Data map v${old} is the draft now. Save it once its rows have been counted.`
                : `Data map v${old} restored as v${number}`,
            );
            await read();
          }}
        />
      )}
      {names && (
        <Names
          page={page}
          table={names}
          why={why}
          onClose={() => {
            setNames(undefined);
            doing('names');
          }}
        />
      )}
      <SaveVersion
        key={asking?.to === 'save' ? 'open' : 'closed'}
        open={asking?.to === 'save'}
        title={`Save data map v${(version?.number ?? 0) + 1}`}
        first={!version}
        warning={leaves}
        suggested={suggested}
        onClose={() => setAsking(undefined)}
        save={async (note) => {
          await save(note, asking?.seen ?? null);
          setAsking(undefined);
          setRestored(undefined);
          await read();
        }}
      />
      <Dialog
        open={asking?.to === 'discard'}
        onClose={() => setAsking(undefined)}
        title={fresh ? 'Start again?' : draft ? `Discard the draft by ${draft.person}?` : 'Discard the draft?'}
        about={
          version
            ? `Every change since version ${version.number} will be lost, including decisions about names. This cannot be undone.`
            : 'The suggestion, every change to it and every decision about names will be lost. This cannot be undone.'
        }
        footer={
          <>
            <Button onClick={() => setAsking(undefined)}>Cancel</Button>
            <Button
              kind="danger"
              onClick={() => {
                setRestored(undefined);
                send('discard', { seen: asking?.seen ?? null }, 'Draft discarded');
                setAsking(undefined);
              }}
            >
              {fresh ? 'Start again' : 'Discard'}
            </Button>
          </>
        }
      />
      <Foot
        why={map ? undefined : bare ? 'Reading the columns' : 'There is no data map yet'}
        wait={
          !map
            ? undefined
            : unsettled
              ? busy === 'suggest'
                ? 'Reading the columns'
                : 'Saving your change'
              : unsaved && !first && counting
                ? 'Counting the matches'
                : undefined
        }
        save={async () => {
          if (!unsaved || why) return;
          if (!settled()) return false;
          await save(suggested, seen);
          setRestored(undefined);
          return true;
        }}
        read={read}
        lost={problem !== ''}
      />
    </>
  );
}

/** The map with only what was chosen in it. */
function after(map: DataMap, { set, table, column, kind, use, on }: Change): DataMap {
  if (set === 'use')
    return { ...map, columns: map.columns.map((c) => (c.name === column ? { ...c, use: use as ColumnUse } : c)) };
  if (set === 'outcome') return { ...map, outcome: { ...map.outcome, kind: kind as DataMap['outcome']['kind'] } };
  if (set.startsWith('outcome-')) return { ...map, outcome: { ...map.outcome, [set.slice(8)]: column } };
  if (table)
    return { ...map, joins: map.joins.map((j) => (j.table === table ? { ...j, [set.slice(5)]: on ?? column } : j)) };
  return { ...map, [set]: column };
}

function Draft({ page: { version, draft, changed }, looking }: { page: MapPage; looking: boolean }) {
  const guide = useGuide();
  const [open, setOpen] = useState(false);
  if (!version)
    return (
      <Message tone="info">
        {looking
          ? 'This is a suggestion. Nothing uses it until somebody has checked and saved it.'
          : guide
            ? 'This is a suggestion. Check it and change what is wrong. It is saved when you continue.'
            : 'This is a suggestion. Check it, change what is wrong, and save it. Nothing uses it until you do.'}
      </Message>
    );
  if (changed.length === 0) return null;
  return (
    <>
      <Message
        tone="info"
        actions={
          <Button small aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'See'} {many(changed.length, 'change')}
          </Button>
        }
      >
        {draft
          ? `These changes are a draft by ${draft.person}. ${guide ? 'They are saved when you continue.' : 'Nothing uses them until they are saved.'}`
          : `The tables have changed since this version was saved. Check the map${guide ? '. It is saved when you continue.' : ', and save it again.'}`}
      </Message>
      {open && (
        <Card flush>
          <Differences rows={changed} before={`v${version.number}`} after={draft ? 'Draft' : 'Now'} />
        </Card>
      )}
    </>
  );
}

interface Part {
  page: MapPage;
  map: DataMap;
  main: MapTable;
  why: string | undefined;
  change: (what: Change) => void;
}
const NONE = { value: '', label: 'Not mapped' };

function Settings({ page, map, main, why, change, suggest }: Part & { suggest: (main: string) => void }) {
  const { goal, tables, problems } = page;
  const { noun, nouns, past } = goal.question;
  const columns = (types?: ColumnType[]) =>
    main.columns
      .filter((c) => !types || types.includes(c.type))
      .map((c) => ({ value: c.name, label: c.name, note: TYPES[c.type] }));
  /** Whatever is chosen stays in the list, also when it is of the wrong type. */
  const withNow = (options: ReturnType<typeof columns>, now: string) =>
    options.some((o) => o.value === now) ? options : [...options, { value: now, label: now, note: 'Does not fit' }];
  const pick = (set: 'name' | 'owner' | 'start' | 'term' | 'money', types?: ColumnType[]) => ({
    value: map[set] ?? '',
    why,
    options: [NONE, ...columns(types).filter((c) => set !== 'name' || c.value !== map.id)],
    onChange: (column: string) => change({ set, column: column || null }),
  });
  const { outcome } = map;
  const happened = page.main?.happened;
  const uncounted = page.working ? 'Counting…' : 'Not counted.';
  const noMeans =
    outcome.kind === 'yes_no' ? ` “No” or blank means still active. Active ${nouns} are scored in every run.` : '';
  return (
    <>
      <Card
        title={`What each ${noun} is`}
        about="ChurnGrid suggests these from the names of the columns and what they hold. Change any that are wrong."
      >
        <div className="fields">
          <Field label={`Table with one row for each ${noun}`} error={problems.main}>
            <Dropdown
              value={map.main}
              why={why}
              options={tables.map((t) => ({ value: t.id, label: t.label, note: many(t.rows, 'row') }))}
              onChange={suggest}
            />
          </Field>
          <Field
            label="ID"
            error={problems.id}
            hint={page.main?.records === null ? uncounted : `${number(page.main?.records ?? 0)} different ${nouns}.`}
          >
            <Dropdown
              value={map.id}
              why={why}
              options={columns()}
              onChange={(column) => change({ set: 'id', column })}
            />
          </Field>
          <Field label="Name">
            <Dropdown {...pick('name')} />
          </Field>
          <Field label="Account manager">
            <Dropdown {...pick('owner')} />
          </Field>
        </div>
      </Card>
      <Card title="What happened" about="The answer the model learns to predict.">
        <div className="fields">
          <Field label="Recorded as">
            <Dropdown
              value={outcome.kind}
              why={why}
              options={[
                { value: 'date', label: `A date: when they ${past}` },
                { value: 'yes_no', label: 'Yes or no' },
              ]}
              onChange={(kind) => change({ set: 'outcome', kind })}
            />
          </Field>
          <Field
            label="Outcome column"
            error={problems.outcome}
            hint={
              problems.outcome
                ? undefined
                : [
                    happened === undefined
                      ? ''
                      : happened === null
                        ? uncounted
                        : `${number(happened)} of them ${past}.`,
                    noMeans,
                  ].join('')
            }
          >
            <Dropdown
              value={outcome.column}
              why={why}
              options={withNow(columns([outcome.kind]), outcome.column)}
              onChange={(column) => change({ set: 'outcome-column', column })}
            />
          </Field>
          {outcome.kind === 'yes_no' && (
            <Field
              label="Date of each row"
              hint={
                outcome.at
                  ? 'Lets the test use later rows only.'
                  : 'Without it the test is weaker, and tables with dates are not used: nobody can say which rows came before.'
              }
            >
              <Dropdown
                value={outcome.at ?? ''}
                why={why}
                options={[NONE, ...columns(['date'])]}
                onChange={(column) => change({ set: 'outcome-at', column: column || null })}
              />
            </Field>
          )}
        </div>
      </Card>
      <Card title="Dates and money" about="Used to work out renewals and value at risk.">
        <div className="fields">
          <Field label="Start date" error={problems.start}>
            <Dropdown {...pick('start', ['date'])} />
          </Field>
          <Field label="Contract length in months">
            <Dropdown {...pick('term', ['number'])} />
          </Field>
          <Field
            label="Amount each month"
            hint={
              map.money
                ? `Value at risk is the chance × this amount × ${map.term ? 'the contract length' : many(goal.question.value_months, 'month')}.`
                : `Without it, ${nouns} are ranked by chance alone.`
            }
          >
            <Dropdown {...pick('money', ['number'])} />
          </Field>
        </div>
      </Card>
    </>
  );
}

const USES: { value: Exclude<ColumnUse, 'role'>; label: string }[] = [
  { value: 'use', label: 'Use for scoring' },
  { value: 'show', label: 'Show only' },
  { value: 'after', label: 'Leave out: known afterwards' },
  { value: 'overwritten', label: 'Leave out: gets overwritten' },
];
function Uses({ page, map, main, why, change }: Part) {
  const [words, setWords] = useState('');
  const against = page.main?.against ?? [];
  const shown = map.columns.filter((c) => c.name.toLowerCase().includes(words.trim().toLowerCase()));
  return (
    <Card
      title="How each column is used"
      about="Columns filled in only after the outcome would give the answer away, so they are left out."
      flush
    >
      {against.length > 0 && (
        <Message tone="warn">
          {many(against.length, 'column')} may give the answer away: {against.slice(0, 5).join(', ')}
          {against.length > 5 && ` and ${against.length - 5} more`}.
        </Message>
      )}
      {map.columns.length > 15 && (
        <div className="row inset">
          <SearchBox label="Find a column" placeholder="Find a column" value={words} onChange={setWords} />
          {shown.length === 0 && <span className="muted small">No column has this in its name.</span>}
          <span className="sr" role="status">
            {words.trim() && `${many(shown.length, 'column')} found`}
          </span>
        </div>
      )}
      <Table
        label="Columns and their use"
        dense
        rows={shown}
        rowKey={(c) => c.name}
        columns={[
          {
            title: 'Column',
            cell: (c) => (
              <>
                <strong className="wrap">{c.name}</strong>{' '}
                <span className="muted small">
                  {TYPES[main.columns.find((m) => m.name === c.name)?.type ?? 'text']}
                </span>
              </>
            ),
          },
          {
            title: 'Examples',
            wide: true,
            cell: (c) => <span className="muted small wrap">{page.main?.examples[c.name]?.join(', ') || '–'}</span>,
          },
          {
            title: 'Use',
            wide: true,
            cell: (c) =>
              c.use === 'role' ? (
                <span className="small">Used above</span>
              ) : c.name === map.id || c.name === map.name ? (
                <span className="small">Show only</span>
              ) : (
                <>
                  <Dropdown
                    label={`Use of ${c.name}`}
                    value={c.use}
                    why={why}
                    options={USES}
                    onChange={(use) => change({ set: 'use', column: c.name, use })}
                  />
                  {against.includes(c.name) && (
                    <Badge tone="warn" icon={TriangleAlert}>
                      It may give the answer away
                    </Badge>
                  )}
                </>
              ),
          },
        ]}
      />
    </Card>
  );
}
