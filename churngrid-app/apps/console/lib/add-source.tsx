'use client';
import type { FileChoices, FileProfile, TableProfile } from '@churngrid/contract';
import { BOOKS_KINDS, type ColumnType, isApproved } from '@churngrid/contract';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Dropdown,
  Field,
  LinkButton,
  Message,
  Pick,
  SearchBox,
  Table,
  TextField,
  useToast,
} from '@churngrid/ui';
import { Box, Database, File, FileUp, Flow, Link, Receipt } from '@churngrid/ui/icons';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { DatabaseForm, useDatabase } from './add-database.tsx';
import { FileSteps, useAt, useFile } from './add-file.tsx';
import { LinkForm } from './add-link.tsx';
import { ask, goTo, Refused, useForm } from './ask.ts';
import { ApprovalForm } from './books.tsx';
import { useHere } from './inside.tsx';
import { FLAGS, KINDS, many, number, share, TYPES } from './sources.ts';

interface Column {
  name: string;
  type: ColumnType;
  writing: TableProfile['columns'][number]['writing'];
  keep: boolean;
}
interface ChosenTable {
  on: boolean;
  open: boolean;
  columns: Column[];
}
/** More than this, and nobody wants all of them. */
const MANY = 8;
const suggested = (found: FileProfile): ChosenTable[] =>
  found.tables.map((t) => ({
    // Where rows are known to be held back, somebody has to want what is left
    on: found.tables.length <= MANY && t.sight !== 'part' && t.sight !== 'filtered',
    open: found.tables.length === 1,
    // Contact details, card numbers and the like stay out unless somebody asks for them (FR-43)
    columns: t.columns.map(({ name, type, writing, flag }) => ({ name, type, writing, keep: !flag })),
  }));

/** One that was just approved over there, as the address says it. */
export const approvedIn = (query: URLSearchParams) => {
  const [id, kind] = [query.get('connection') ?? '', query.get('kind') ?? ''];
  return id && isApproved(kind) ? { id, kind } : undefined;
};

/** The four moves of adding a source: its kind, the way in, the tables and a name (FR-32). */
export function AddSource(props: {
  open: boolean;
  onClose: () => void;
  /** Somebody is back from approving this one, and goes on with it. */
  approved?: ReturnType<typeof approvedIn>;
  added: (source: string) => void;
}) {
  const { open, onClose, approved } = props;
  const [kind, setKind] = useState<keyof typeof KINDS>();
  const file = useFile();
  const database = useDatabase();
  const [after, setAfter] = useState('');
  const { resume } = database;
  useEffect(() => {
    if (!approved) return;
    setKind(approved.kind);
    resume(approved.id).catch((e: Refused) => setAfter(e.message));
  }, [approved, resume]);
  const close = (used = false) => {
    file.drop(used);
    database.drop(used);
    setKind(undefined);
    setAfter('');
    onClose();
  };
  const back = () => {
    // From the tables to the way in, and from there to the kinds
    if (file.sending || file.upload) file.drop();
    else if (database.connection || database.looking) database.drop();
    else {
      setKind(undefined);
      setAfter('');
    }
  };
  const done = (source: string) => {
    close(true);
    props.added(source);
  };
  const upload = file.upload?.status === 'ready' && file.upload.found ? file.upload : undefined;
  const connection = database.connection?.status === 'ready' ? database.connection : undefined;
  return (
    <Dialog
      open={open}
      onClose={close}
      unsaved={file.held || database.held}
      wide
      title={kind === 'file' ? 'Upload a file' : kind ? KINDS[kind] : 'Add a source'}
      about={kind ? undefined : 'Anything that holds a table.'}
      footer={
        <>
          {kind && <Button onClick={back}>Back</Button>}
          <Button onClick={() => close()}>Close</Button>
        </>
      }
    >
      {!kind && (
        <Pick
          onPick={setKind}
          options={[
            { value: 'postgres', icon: Database, title: KINDS.postgres, note: 'Read-only database sign-in' },
            { value: 'mysql', icon: Database, title: KINDS.mysql, note: 'Read-only database sign-in' },
            { value: 'sqlserver', icon: Database, title: KINDS.sqlserver, note: '2016 or later, or Azure SQL' },
            { value: 's3', icon: Box, title: KINDS.s3, note: 'Files in a bucket, also at R2 or MinIO' },
            { value: 'hubspot', icon: Flow, title: KINDS.hubspot, note: 'Companies, deals, contacts and tickets' },
            ...BOOKS_KINDS.map((value) => ({
              ...{ value, icon: Receipt, title: KINDS[value] },
              note: 'Sales invoices and when they were paid',
            })),
            { value: 'sheets', icon: File, title: KINDS.sheets, note: 'One sheet that you choose at Google' },
            {
              value: 'link',
              icon: Link,
              title: KINDS.link,
              note: 'An https address that gives the file',
            },
            { value: 'file', icon: FileUp, title: 'Upload a file', note: 'XLSX, CSV, TSV, Parquet or JSON Lines' },
          ]}
        />
      )}
      {kind === 'file' && !upload && <FileSteps file={file} />}
      {kind === 'file' && upload?.found && (
        <Choose
          key={`${upload.id} ${JSON.stringify(upload.choices)}`}
          found={upload.found}
          name={upload.name}
          from={{ upload: upload.id }}
          done={done}
        >
          <ReadAgain found={upload.found} choices={upload.choices} again={file.again} />
        </Choose>
      )}
      <p className="sr" role="status">
        {(upload || connection) && 'The tables are here. Choose what to copy.'}
      </p>
      {kind && isApproved(kind) && !connection && <ApprovalForm kind={kind} database={database} after={after} />}
      {kind && kind !== 'file' && !isApproved(kind) && (
        // Kept behind the tables, so that going back does not mean typing everything again
        <div hidden={Boolean(connection)}>
          {kind === 'link' ? <LinkForm database={database} /> : <DatabaseForm kind={kind} database={database} />}
        </div>
      )}
      {connection?.found && (
        <Choose
          key={`${connection.id} ${JSON.stringify(connection.choices)}`}
          found={connection.found}
          name={connection.name}
          from={{ connection: connection.id }}
          done={done}
        >
          {(kind === 'sheets' || kind === 'link') && (
            <ReadAgain found={connection.found} choices={connection.choices} again={database.again} />
          )}
        </Choose>
      )}
    </Dialog>
  );
}

const SEPARATORS = [
  { value: ',', label: 'Comma' },
  { value: ';', label: 'Semicolon' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Vertical bar' },
];
const ENCODINGS = [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'windows-1252', label: 'Windows-1252, from older programs' },
  { value: 'utf-16-le', label: 'UTF-16' },
  { value: 'utf-16-be', label: 'UTF-16, high byte first' },
];

/** What a person should know before they rely on this file. */
function notesOn(found: FileProfile): ReactNode[] {
  const named = (t: TableProfile) => (found.tables.length > 1 && t.name ? `“${t.name}”: ` : '');
  const out: ReactNode[] = [];
  for (const t of found.tables) {
    if (t.heading_row && t.heading_row > 1)
      out.push(`${named(t)}the headings are on row ${t.heading_row}, so the rows above were skipped.`);
    if (t.skipped)
      out.push(
        `${named(t)}${many(t.skipped, 'row')} had more values than headings and ${t.skipped === 1 ? 'was' : 'were'} left out (${t.skipped_rows
          .slice(0, 5)
          .map((n) => `row ${number(n)}`)
          .join(', ')}${t.skipped > 5 ? ' and more' : ''}).`,
      );
    if (t.shortened) out.push(`${named(t)}${many(t.shortened, 'long value')} will be cut to 4,000 characters.`);
  }
  const unsure = found.tables.filter((t) => t.sight === 'unknown');
  if (unsure.length > 0)
    out.push(
      `SQL Server can hide rows from a sign-in without a word. ChurnGrid cannot tell whether it does so in ${
        unsure.length === found.tables.length && unsure.length > 1
          ? 'these tables'
          : `${unsure
              .slice(0, 3)
              .map((t) => `“${t.name}”`)
              .join(', ')}${unsure.length > 3 ? ` and ${many(unsure.length - 3, 'other')}` : ''}`
      }. Ask whoever runs the database whether a security policy filters them. With the right VIEW DEFINITION in the database, ChurnGrid can look for policies itself.`,
    );
  if (found.can_write)
    out.push('this sign-in could also change the database. ChurnGrid never does, but one that can only read is safer.');
  if (found.unread)
    out.push(`${many(found.unread, 'character')} could not be read. Try another way of writing text below.`);
  for (const l of found.left_out) out.push(`“${l.name}” was left out. ${l.why}`);
  return out.map((n) => (typeof n === 'string' ? n.charAt(0).toUpperCase() + n.slice(1) : n));
}

/** The last two moves, which are the same whatever the tables came out of. */
function Choose(props: {
  found: FileProfile;
  /** Of the file or the database. It is what the source is called, unless somebody changes it. */
  name: string;
  from: { upload: string } | { connection: string };
  done: (source: string) => void;
  children?: ReactNode;
}) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const { found, from } = props;
  const [tables, setTables] = useState(() => suggested(found));
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Whatever had the focus before has gone
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const { busy, faults, message, run } = useForm(form);
  const change = (i: number, to: Partial<ChosenTable>) =>
    setTables((now) => now.map((t, n) => (n === i ? { ...t, ...to } : t)));
  const on = tables.filter((t) => t.on).length;
  const notes = notesOn(found);
  const [search, setSearch] = useState('');
  const shown = (t: TableProfile) => (t.name ?? '').toLowerCase().includes(search.trim().toLowerCase());
  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get('name') ?? '');
        run(async () => {
          const { id } = await ask<{ id: string }>(
            `${at}/sources`,
            {
              ...from,
              name,
              tables: tables.flatMap((t, i) =>
                t.on
                  ? [
                      {
                        name: found.tables[i]?.name ?? null,
                        columns: t.columns,
                        // The tick says it, right above the words about the rows
                        ...(found.tables[i]?.sight === 'part' ? { partly: true } : {}),
                      },
                    ]
                  : [],
              ),
            },
            me.token,
          );
          say(`${name.trim()} added, ${many(on, 'table')}`);
          props.done(id);
        });
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      {faults.tables && <Message tone="bad">{faults.tables}</Message>}
      {notes.length > 0 && (
        <Message tone="warn">
          {notes.slice(0, 6).map((n, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the notes never move
            <span key={i} className="line">
              {n}
            </span>
          ))}
          {notes.length > 6 && <span className="line">And {many(notes.length - 6, 'more note')}.</span>}
        </Message>
      )}
      <h3 ref={heading} tabIndex={-1}>
        Choose tables
      </h3>
      {found.tables.length > MANY && <SearchBox label="Search the tables" value={search} onChange={setSearch} />}
      <span className="sr" role="status">
        {search.trim() && `${many(found.tables.filter(shown).length, 'table')} found`}
      </span>
      {found.tables.every((t) => !shown(t)) && <p className="muted">No table has “{search.trim()}” in its name.</p>}
      <div className="stack">
        {found.tables.map((t, i) => {
          const chosen = tables[i];
          if (!chosen || !shown(t)) return null;
          return (
            <OneTable
              // biome-ignore lint/suspicious/noArrayIndexKey: the tables never move, and one may have no name
              key={i}
              table={t}
              chosen={chosen}
              file={props.name}
              sample={found.kind in KINDS && t.looked_at < t.rows}
              onChange={(to) => change(i, to)}
            />
          );
        })}
      </div>
      {props.children}
      <Field label="Name this source" error={faults.name}>
        <TextField name="name" defaultValue={props.name.slice(0, 120)} maxLength={120} />
      </Field>
      <div className="row">
        <Button kind="primary" type="submit" busy={busy} why={on ? undefined : 'Choose at least one table.'}>
          Add {many(on, 'table')}
        </Button>
      </div>
    </form>
  );
}

function OneTable(props: {
  table: TableProfile;
  chosen: ChosenTable;
  file: string;
  /** Whether only some of the rows were looked at. */
  sample: boolean;
  onChange: (to: Partial<ChosenTable>) => void;
}) {
  const { table, chosen, sample, onChange } = props;
  const id = useId();
  const name = table.name ?? props.file;
  const names = table.columns.slice(0, 6).map((c) => c.name);
  const set = (column: string, to: Partial<Column>) =>
    onChange({ columns: chosen.columns.map((c) => (c.name === column ? { ...c, ...to } : c)) });
  const flagged = table.columns.filter((c) => c.flag).length;
  type Both = TableProfile['columns'][number] & { chosen: Column };
  const rows = table.columns.flatMap((c, i): Both[] =>
    chosen.columns[i] ? [{ ...c, chosen: chosen.columns[i] }] : [],
  );
  return (
    <div className="stack sm">
      <Checkbox checked={chosen.on} onChange={(on) => onChange({ on })}>
        <strong className="wrap">{name}</strong>{' '}
        <span className="muted small wrap">
          {table.about && 'About '}
          {many(table.rows, 'row')}, {many(table.columns.length, 'column')}: {names.join(', ')}
          {table.columns.length > names.length && '…'}
        </span>
      </Checkbox>
      {table.sight === 'part' && (
        <Message tone="warn">
          PostgreSQL has row-level security here, and may show this sign-in only some of the rows. Every count and score
          would leave out the rest. Ask whoever runs the database for a policy that shows it every row, or for BYPASSRLS
          on its role. Tick this table only if the rows it sees are all that you want.
        </Message>
      )}
      {table.sight === 'filtered' && (
        <Message tone="warn">
          A security policy of SQL Server filters the rows here, and ChurnGrid cannot tell whether this sign-in is given
          all of them. Ask whoever runs the database before you tick this table.
        </Message>
      )}
      <p className="small">
        <LinkButton aria-expanded={chosen.open} aria-controls={id} onClick={() => onChange({ open: !chosen.open })}>
          {chosen.open ? 'Hide the columns' : 'Look at the columns'}
          <span className="sr"> of {name}</span>
        </LinkButton>
        {flagged > 0 && <span className="muted">. {many(flagged, 'column')} left out for privacy</span>}
      </p>
      <div id={id} hidden={!chosen.open}>
        {chosen.open && sample && <p className="muted small">Worked out from {many(table.looked_at, 'row')}.</p>}
        {chosen.open && (
          <Table<Both>
            label={`Columns of ${name}`}
            dense
            rows={rows}
            rowKey={(c) => c.name}
            columns={[
              {
                title: 'Copy',
                cell: (c) => (
                  <Checkbox checked={c.chosen.keep} disabled={!chosen.on} onChange={(keep) => set(c.name, { keep })}>
                    <strong className="wrap">{c.name}</strong>
                  </Checkbox>
                ),
              },
              {
                title: 'Holds',
                cell: (c) => (
                  <Dropdown
                    label={`What ${c.name} holds`}
                    value={c.chosen.type}
                    disabled={!chosen.on || !c.chosen.keep}
                    options={(Object.keys(TYPES) as ColumnType[])
                      .filter((t) => t !== 'empty' || c.type === 'empty')
                      .map((t) => ({ value: t, label: TYPES[t] }))}
                    onChange={(to) =>
                      set(c.name, {
                        type: to as ColumnType,
                        // As it was found, or the usual way here for a column that was not taken for dates
                        writing: to === c.type ? c.writing : to === 'date' ? { day_first: true } : {},
                      })
                    }
                  />
                ),
              },
              { title: 'Blank', cell: (c) => share(c.blank, sample ? table.looked_at : table.rows) },
              {
                title: 'Different values',
                number: true,
                cell: (c) => `${number(c.distinct)}${c.more || (sample && c.type !== 'yes_no') ? '+' : ''}`,
              },
              {
                title: 'Examples',
                wide: true,
                cell: (c) => (
                  <Examples
                    column={c}
                    dayFirst={c.chosen.type === 'date' ? c.chosen.writing.day_first : undefined}
                    onDayFirst={(day_first) => set(c.name, { writing: { ...c.chosen.writing, day_first } })}
                  />
                ),
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}

function Examples(props: {
  column: TableProfile['columns'][number];
  dayFirst: boolean | undefined;
  onDayFirst: (on: boolean) => void;
}) {
  const { column: c } = props;
  return (
    <div className="stack sm">
      <span className="muted wrap">{c.examples.map((e) => e.slice(0, 40)).join(', ') || 'Nothing in it'}</span>
      {c.flag && <Badge tone="warn">{FLAGS[c.flag]}, left out unless ticked</Badge>}
      {props.dayFirst !== undefined && (
        <span className="stack sm">
          {c.assumed && <span className="small">Nothing says which comes first, so this is assumed.</span>}
          <Dropdown
            label={`Order of day and month in ${c.name}`}
            value={props.dayFirst ? 'day' : 'month'}
            options={[
              { value: 'day', label: 'Day first, 31/12' },
              { value: 'month', label: 'Month first, 12/31' },
            ]}
            onChange={(v) => props.onDayFirst(v === 'day')}
          />
        </span>
      )}
      {c.misfits > 0 && (
        <span className="small">
          {many(c.misfits, 'value')} will be blank, such as{' '}
          {c.misfit_examples.map((e) => `“${e.slice(0, 30)}”`).join(', ')}
        </span>
      )}
    </div>
  );
}

/** For when the separator, the way of writing text or the heading row was worked out wrongly (FR-38). */
function ReadAgain(props: {
  found: FileProfile;
  choices: FileChoices;
  again: (choices: FileChoices) => Promise<void>;
}) {
  const { found, choices } = props;
  const heading = found.tables.length === 1 ? found.tables[0]?.heading_row : null;
  const [separator, setSeparator] = useState<string>(found.separator ?? '');
  const [encoding, setEncoding] = useState<string>(found.encoding ?? '');
  const [row, setRow] = useState(heading ? String(heading) : '');
  const [fault, setFault] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!found.separator && !found.encoding && !heading) return null;
  const go = async () => {
    const at = Number(row);
    if (heading && !(Number.isInteger(at) && at >= 1 && at <= 1000)) {
      setFault('Enter a row from 1 to 1,000.');
      return goTo(field.current);
    }
    setFault('');
    setMessage('');
    setBusy(true);
    const again = props.again({
      ...choices,
      ...(found.separator && separator !== found.separator ? { separator: separator as ',' } : {}),
      ...(found.encoding && encoding !== found.encoding ? { encoding: encoding as 'utf-8' } : {}),
      ...(heading && at !== heading ? { heading_row: at } : {}),
    });
    await again.catch((e) => {
      if (!(e instanceof Refused)) throw e;
      setMessage(e.message);
    });
    setBusy(false);
  };
  const same =
    separator === (found.separator ?? '') &&
    encoding === (found.encoding ?? '') &&
    row === (heading ? String(heading) : '');
  return (
    <details className="more">
      <summary>Not what you expected? Change how the file is read</summary>
      {message && <Message tone="bad">{message}</Message>}
      <div className="fields">
        {found.separator && (
          <Field label="Between values">
            <Dropdown options={SEPARATORS} value={separator} onChange={setSeparator} />
          </Field>
        )}
        {found.encoding && (
          <Field label="Way of writing text">
            <Dropdown options={ENCODINGS} value={encoding} onChange={setEncoding} />
          </Field>
        )}
        {heading && (
          <Field label="Row with the headings" error={fault || undefined}>
            <TextField ref={field} value={row} onChange={setRow} inputMode="numeric" maxLength={4} />
          </Field>
        )}
      </div>
      <div className="row">
        <Button onClick={go} busy={busy} why={same ? 'Change something above first.' : undefined}>
          Read it again
        </Button>
      </div>
    </details>
  );
}
