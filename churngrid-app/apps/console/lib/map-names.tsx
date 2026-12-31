'use client';
import type { Closeness } from '@churngrid/contract';
import {
  Badge,
  Button,
  Dialog,
  Dropdown,
  Empty,
  Message,
  Pager,
  SearchBox,
  Suggest,
  Table,
  Tabs,
  type Tone,
  useToast,
} from '@churngrid/ui';
import { Box, CircleCheck } from '@churngrid/ui/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, goTo, Refused } from './ask.ts';
import { Moment } from './frame.tsx';
import { useHere } from './inside.tsx';
import type { MapPage, NameRow, NamesPage } from './map.ts';
import { many, number } from './sources.ts';

const SIZE = 20;
const HOW: Record<Closeness, { words: string; tone?: Tone }> = {
  same: { words: 'Same name', tone: 'ok' },
  close: { words: 'Very close', tone: 'info' },
  possible: { words: 'Possible', tone: 'warn' },
  several: { words: 'More than one fits', tone: 'warn' },
  none: { words: 'Nothing close' },
};
type State = 'wait' | 'yes' | 'no';

/** Names that ChurnGrid suggests and a person decides about, one spelling at a time (FR-115, FR-116). */
export function Names({
  page,
  table,
  why,
  onClose,
}: {
  page: MapPage;
  table: string;
  why: string | undefined;
  onClose: () => void;
}) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const { noun, nouns } = page.goal.question;
  const [state, setState] = useState<State>('wait');
  const [number_, setNumber] = useState(0);
  const [names, setNames] = useState<NamesPage>();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  /** For whoever hears the page and does not see the row go. */
  const [told, setTold] = useState('');
  const box = useRef<HTMLDivElement>(null);
  /** The row whose name was decided last. The one that takes its place gets the focus. */
  const row = useRef<number>(undefined);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState(false);
  const latest = useRef(0);
  const read = useCallback(async () => {
    const turn = ++latest.current;
    const query = new URLSearchParams({ goal: page.goal.id, table, state, page: String(number_), search });
    try {
      const found = await ask<NamesPage>(`${at}/map/names/one?${query}`);
      if (turn !== latest.current) return;
      setProblem('');
      setNames(found);
      setTold(search ? `${many(found.total, 'name')} found` : '');
      // The last one on this page has just been decided
      if (found.names.length === 0 && number_ > 0) setNumber(number_ - 1);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (turn === latest.current) setProblem(e.message);
    }
  }, [at, page.goal.id, table, state, number_, search]);
  useEffect(() => {
    read();
  }, [read]);
  useEffect(() => {
    if (typed === search) return;
    const later = setTimeout(() => {
      setSearch(typed);
      setNumber(0);
    }, 250);
    return () => clearTimeout(later);
  }, [typed, search]);
  useEffect(() => {
    if (!names || row.current === undefined) return;
    const rows = box.current?.querySelectorAll('tbody tr') ?? [];
    const next = rows[Math.min(row.current, rows.length - 1)] ?? box.current;
    row.current = undefined;
    next?.querySelector<HTMLElement>('input, button:not(:disabled)')?.focus();
  }, [names]);

  const send = async (name: string, path: string, body: Decision, done?: (answer: { approved?: number }) => void) => {
    setBusy(name);
    try {
      const answer = await ask<{ approved?: number }>(
        `${at}/map/names${path}`,
        { goal: page.goal.id, table, about: names?.about, ...body },
        me.token,
      );
      done?.(answer);
      row.current = names?.names.findIndex((n) => n.name === name);
      await read();
      if (path !== '/same')
        setTold(`${name}: ${path === '/undo' ? 'undone' : body.record === null ? 'not a match' : 'approved'}.`);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      // Whatever has changed since is on the page now, with the reason beneath it
      await read();
      setProblem(e.message);
    }
    setBusy('');
  };
  const show = (next: string) => {
    if (next === state) return;
    setState(next as State);
    setNumber(0);
    setNames(undefined);
    setTyped('');
    setSearch('');
    setAsking(false);
  };
  const counts = names?.counts ?? page.joins[table]?.counted?.names ?? { yes: 0, no: 0, wait: 0 };
  const label = page.tables.find((t) => t.id === table)?.label ?? '';
  const part = { noun, why, busy, send, goal: page.goal.id };
  const by = why ? 'a person decides' : 'you decide';
  const list = () => {
    if (!names) return problem ? null : <Moment />;
    return (
      <div className="stack">
        {(counts[state] > SIZE || search) && (
          <SearchBox label="Find a name" placeholder="Find a name" value={typed} onChange={setTyped} />
        )}
        {state === 'wait' && names.same > 0 && !search && (
          <Same
            count={names.same}
            nouns={nouns}
            why={why}
            asking={asking}
            busy={busy === 'same'}
            onAsk={setAsking}
            onApprove={() =>
              send('same', '/same', {}, ({ approved = 0 }) => {
                setAsking(false);
                say(`${many(approved, 'match', 'matches')} approved`);
              })
            }
          />
        )}
        {names.names.length === 0 ? (
          <Empty
            icon={state === 'wait' && !search ? CircleCheck : Box}
            title={search ? 'No name has this in it' : state === 'wait' ? 'Nothing left to review' : 'None yet'}
          >
            {search
              ? 'Try fewer letters, or look in the other lists.'
              : state === 'wait'
                ? 'Names that arrive later wait here until someone decides.'
                : state === 'yes'
                  ? 'Approved matches are listed here.'
                  : 'Every name has a likely match.'}
          </Empty>
        ) : (
          <Table<NameRow>
            label={`Names in ${label}`}
            dense
            rows={names.names}
            rowKey={(n) => n.name}
            columns={[
              {
                title: `In “${label}”`,
                cell: (n) => (
                  <>
                    <strong className="wrap">{n.name}</strong>
                    <div className="muted small">{many(n.rows, 'row')}</div>
                  </>
                ),
              },
              ...(state === 'yes' ? [approved(noun)] : []),
              {
                title: 'How close',
                cell: (n) => (
                  <Badge {...(HOW[n.close].tone ? { tone: HOW[n.close].tone } : {})}>{HOW[n.close].words}</Badge>
                ),
              },
              {
                title: state === 'yes' ? 'Undo' : `Which ${noun}`,
                ...(state === 'yes' ? { actions: true } : { wide: true }),
                cell: (n) =>
                  state === 'yes' ? (
                    <Button
                      small
                      why={why}
                      busy={busy === n.name}
                      onClick={() => send(n.name, '/undo', { name: n.name })}
                    >
                      Undo<span className="sr"> {n.name}</span>
                    </Button>
                  ) : state === 'wait' ? (
                    <Decide key={JSON.stringify([n.name, n.records])} name={n} {...part} />
                  ) : (
                    <ByHand key={n.name} name={n} {...part} />
                  ),
              },
            ]}
          />
        )}
        <Pager page={number_} size={SIZE} total={names.total} onPage={setNumber} />
      </div>
    );
  };
  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title={`Match names in “${label}”`}
      about={`These rows are matched by name, so ChurnGrid suggests and ${by}. Only approved matches are used, because a wrong one gives one ${noun} another’s history.`}
      footer={
        <>
          {problem ? (
            <span className="grow err" role="alert">
              {problem}
            </span>
          ) : (
            <span className="grow muted small">
              {why ? 'You can look at the names, but not decide.' : 'Kept in the draft data map until that is saved.'}
            </span>
          )}
          <Button kind="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="stack" ref={box}>
        <span className="sr" role="status">
          {told}
        </span>
        <Tabs
          label="Names"
          value={state}
          onChange={show}
          tabs={[
            { id: 'wait', title: `To review (${number(counts.wait)})`, content: list() },
            { id: 'yes', title: `Approved (${number(counts.yes)})`, content: list() },
            { id: 'no', title: `Not matched (${number(counts.no)})`, content: list() },
          ]}
        />
      </div>
    </Dialog>
  );
}

const approved = (noun: string) => ({
  title: noun.charAt(0).toUpperCase() + noun.slice(1),
  wide: true,
  cell: (n: NameRow) => (
    <>
      <span className="wrap">{n.record || n.link?.record}</span>
      <div className="muted small">
        {n.link?.record}, approved by {n.link?.person}
      </div>
    </>
  ),
});

function Same(props: {
  count: number;
  nouns: string;
  why: string | undefined;
  asking: boolean;
  busy: boolean;
  onAsk: (on: boolean) => void;
  onApprove: () => void;
}) {
  const { count, nouns, why, asking, busy, onAsk, onApprove } = props;
  if (!asking)
    return (
      <div className="row apart">
        <span className="muted small">
          {count === 1 ? 'One name is' : `${number(count)} names are`} the same apart from capitals, punctuation or
          words such as Ltd.
        </span>
        <Button small why={why} onClick={() => onAsk(true)}>
          Approve {count === 1 ? 'it' : 'those together'}
        </Button>
      </div>
    );
  return (
    <Message
      tone="warn"
      title={count === 1 ? 'Approve this match?' : `Approve ${number(count)} matches together?`}
      actions={
        <span className="row">
          <Button small kind="primary" busy={busy} onClick={onApprove}>
            {count === 1 ? 'Approve' : `Approve all ${number(count)}`}
          </Button>
          <Button small onClick={() => onAsk(false)}>
            Not yet
          </Button>
        </span>
      }
    >
      Two different {nouns} can still share a name. Look through the list first if that is likely.
    </Message>
  );
}

/** What is sent about one name. The record is `null` when none of them is a match. */
interface Decision {
  name?: string;
  record?: string | null;
}
interface RowPart {
  name: NameRow;
  noun: string;
  why: string | undefined;
  busy: string;
  goal: string;
  send: (name: string, path: string, body: Decision) => Promise<void>;
}
/** Up to five records it might be. The closest is chosen until somebody picks another. */
function Decide({ name: n, noun, why, busy, send }: RowPart) {
  const [first] = n.records;
  const [record, setRecord] = useState(first?.id ?? '');
  const [refusing, setRefusing] = useState(false);
  const decide = (to: string | null) => {
    setRefusing(to === null);
    send(n.name, '', { name: n.name, record: to });
  };
  return (
    <div className="row match">
      <span className="grow">
        {n.records.length > 1 ? (
          <Dropdown
            label={`Which ${noun} ${n.name} is`}
            value={record}
            why={why}
            options={n.records.map((r) => ({ value: r.id, label: r.name, note: r.id }))}
            onChange={setRecord}
          />
        ) : (
          <>
            <span className="wrap">{first?.name}</span>
            <span className="muted small line">{first?.id}</span>
          </>
        )}
      </span>
      <Button
        small
        why={why}
        busy={busy === n.name && !refusing}
        disabled={busy === n.name}
        onClick={() => decide(record)}
      >
        Approve<span className="sr"> {n.name}</span>
      </Button>
      <Button
        small
        kind="plain"
        why={why}
        busy={busy === n.name && refusing}
        disabled={busy === n.name}
        onClick={() => decide(null)}
      >
        Not a match<span className="sr">, {n.name}</span>
      </Button>
    </div>
  );
}

/** Nothing was close, or somebody said so. It can still be linked to a record that is looked up. */
function ByHand({ name: n, noun, why, busy, send, goal }: RowPart) {
  const at = useAt();
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  const [fault, setFault] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const refuse = (text: string) => {
    setFault(text);
    goTo(form.current?.querySelector('input'));
  };
  const [looking, setLooking] = useState(false);
  const search = useCallback(
    (words: string) =>
      ask<{ records: { id: string; name: string }[] }>(
        `${at}/map/records?${new URLSearchParams({ goal, search: words })}`,
      ).then((a) => a.records),
    [at, goal],
  );
  useEffect(() => {
    if (typed.trim().length < 2) return setFound([]);
    let gone = false;
    const later = setTimeout(
      () =>
        search(typed).then(
          (records) => !gone && setFound(records),
          () => undefined,
        ),
      250,
    );
    return () => {
      gone = true;
      clearTimeout(later);
    };
  }, [typed, search]);
  const link = async () => {
    const words = typed.trim().toLowerCase();
    if (!words) return refuse('Enter a name or ID.');
    let records: { id: string; name: string }[];
    setLooking(true);
    try {
      records = await search(typed);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return refuse(e.message);
    } finally {
      setLooking(false);
    }
    const byId = records.filter((r) => r.id.toLowerCase() === words);
    const fits = byId.length > 0 ? byId : records.filter((r) => r.name.toLowerCase() === words);
    if (fits[1]) return refuse('More than one has this name. Use the ID.');
    if (!fits[0]) return refuse(`No ${noun} has this name or ID.`);
    setFault('');
    await send(n.name, '', { name: n.name, record: fits[0].id });
  };
  return (
    <form
      ref={form}
      className="row match"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        link();
      }}
    >
      <span className="grow">
        <Suggest
          label={`Which ${noun} ${n.name} is`}
          placeholder="Name or ID"
          disabled={Boolean(why)}
          value={typed}
          onChange={(value) => {
            setTyped(value);
            setFault('');
          }}
          // The ID, because two records can have the same name
          options={found.map((r) => ({ value: r.id, label: r.name || r.id, note: r.id }))}
        />
        {fault && (
          <span className="err line" role="alert">
            {fault}
          </span>
        )}
      </span>
      <Button small type="submit" why={why} busy={looking || busy === n.name}>
        Link<span className="sr"> {n.name}</span>
      </Button>
      {n.link && (
        <Button
          small
          kind="plain"
          why={why}
          disabled={busy === n.name}
          onClick={() => send(n.name, '/undo', { name: n.name })}
        >
          Undo<span className="sr"> {n.name}</span>
        </Button>
      )}
    </form>
  );
}
