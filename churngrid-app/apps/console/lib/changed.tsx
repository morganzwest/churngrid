'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Checkbox, Dialog, Dropdown, Field, Message, useToast } from '@churngrid/ui';
import { type ReactNode, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, goTo, useForm } from './ask.ts';
import { useHere } from './inside.tsx';
import { many, questionsOf, type SourcePage, type SourceTable, TYPES } from './sources.ts';

type Change = NonNullable<SourcePage['change']>;
type TableChange = Change['tables'][number];
interface Answer {
  id: string;
  missing: { name: string; now: string | null }[];
  retyped: { name: string; read: 'as-now' | 'as-before' }[];
  add: string[];
}
interface Part {
  source: SourcePage;
  change: Change;
  done: () => Promise<void>;
}

/** One column that seems to have another name, and nothing else to decide. Most changes are like this. */
function renameIn({ tables }: Change) {
  const [table, other] = tables;
  const [gone, second] = table?.missing ?? [];
  if (!table || other || !gone?.match || second || table.retyped.length > 0) return;
  return { table, from: gone.name, to: gone.match.name, share: gone.match.share };
}

/** What has to be decided before a source whose columns changed is copied again (FR-46, FR-47). */
export function Changed(props: Part) {
  return renameIn(props.change) ? <OneRename {...props} /> : <Several {...props} />;
}

function useSettle({ source, change, done }: Part) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  return async (tables: Answer[]) => {
    await ask(`${at}/sources/settle`, { id: source.id, change: change.id, tables }, me.token);
    say('Settled, and the source is being copied');
    await done();
  };
}
const useWhy = () => {
  const { organisation } = useHere();
  return can(organisation.role, 'build') ? undefined : whoCan('build');
};
const inUse = ({ copy }: SourcePage) => (copy === null ? '' : ` Until then, copy v${copy} stays in use.`);
/** Said before a column that a saved data map uses goes (6.4). */
const mapped = (source: SourcePage, table: string, column: string) => {
  const some = questionsOf(
    source.tables.filter((t) => t.id === table),
    column,
  );
  return some.length > 0
    ? ` The data ${some.length > 1 ? 'maps' : 'map'} of ${some.join(' and ')} ${some.length > 1 ? 'use' : 'uses'} “${column}”.`
    : '';
};
const such = (examples: string[]) => {
  const some = examples.slice(0, 3).map((e) => `“${e.slice(0, 30)}”`);
  return some.length > 0 ? `such as ${some.join(', ')}` : '';
};

function OneRename(props: Part) {
  const settle = useSettle(props);
  const why = useWhy();
  const [pressed, setPressed] = useState<'same' | 'other'>();
  const { busy, message, run } = useForm(useRef(null));
  const found = renameIn(props.change);
  if (!found) return null;
  const { table, from, to, share } = found;
  const answer = (same: boolean) => {
    setPressed(same ? 'same' : 'other');
    const now = same ? to : null;
    run(() => settle([{ id: table.id, missing: [{ name: from, now }], retyped: [], add: same ? [] : [to] }]));
  };
  return (
    <>
      {message && <Message tone="bad">{message}</Message>}
      <Message
        tone="warn"
        title={`The column “${from}” has gone${props.source.tables.length > 1 ? ` from “${table.label}”` : ''} and “${to}” is new.`}
        actions={
          <span className="row">
            <Button
              kind="primary"
              small
              why={why}
              busy={busy && pressed === 'same'}
              disabled={busy}
              onClick={() => answer(true)}
            >
              It is the same column
            </Button>
            <Button small why={why} busy={busy && pressed === 'other'} disabled={busy} onClick={() => answer(false)}>
              It is a different column
            </Button>
          </span>
        }
      >
        It looks like a rename: {share}% of {many(table.compared, 'row')} hold the same.
        {mapped(props.source, table.id, from)} Copying has stopped until you decide.{inUse(props.source)}
      </Message>
    </>
  );
}

const GONE = 'gone';
/** A column may have any name, so it never stands alone as a value. */
const called = (name: string) => `=${name}`;
type Picked = Record<string, string>;

function Several(props: Part) {
  const { source, change } = props;
  const settle = useSettle(props);
  const why = useWhy();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [open, setOpen] = useState(false);
  // What it looks like is chosen already, and what nobody can tell is left to the person
  const [picked, setPicked] = useState<Record<string, Picked>>(() =>
    Object.fromEntries(
      change.tables.map((t) => [
        t.id,
        Object.fromEntries(t.missing.flatMap((m) => (m.match ? [[m.name, called(m.match.name)]] : []))),
      ]),
    ),
  );
  const [added, setAdded] = useState<Record<string, string[]>>({});
  const of = (t: TableChange) => picked[t.id] ?? {};
  const free = (t: TableChange) => t.added.filter((a) => !Object.values(of(t)).includes(called(a.name)));
  const names = (t: TableChange) => [...t.missing, ...t.retyped].map((c) => c.name);
  const send = () => {
    if (change.tables.some((t) => names(t).some((n) => !of(t)[n]))) {
      setOpen(true);
      return goTo(form.current?.querySelector('.ddb:has(.ph)'));
    }
    run(() =>
      settle(
        change.tables.map((t) => ({
          id: t.id,
          missing: t.missing.map(({ name }) => {
            const to = of(t)[name] ?? GONE;
            return { name, now: to === GONE ? null : to.slice(1) };
          }),
          retyped: t.retyped.map(({ name }) => ({ name, read: of(t)[name] === 'as-now' ? 'as-now' : 'as-before' })),
          add: free(t).flatMap((a) => (added[t.id]?.includes(a.name) ? [a.name] : [])),
        })),
      ),
    );
  };
  const field = (t: TableChange, name: string, label: string, hint: string, options: [string, string][]) => (
    <Field
      key={name}
      label={<span className="wrap">{label}</span>}
      hint={hint}
      error={open && !of(t)[name] ? `Say what happened to “${name}”.` : undefined}
    >
      <Dropdown
        placeholder="Choose what happened"
        value={of(t)[name] ?? ''}
        why={why}
        options={options.map(([value, label]) => ({ value, label }))}
        onChange={(to) => setPicked((now) => ({ ...now, [t.id]: { ...now[t.id], [name]: to } }))}
      />
    </Field>
  );
  return (
    <Card
      title="Settle what changed"
      about={`Copying has stopped until you say what happened to each column.${inUse(source)}`}
    >
      <form
        ref={form}
        className="stack lg"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {(message || faults.changes) && <Message tone="bad">{message || faults.changes}</Message>}
        {change.tables.map((t) => (
          <fieldset key={t.id} className="stack">
            {source.tables.length > 1 && <legend className="wrap">{t.label}</legend>}
            <div className="fields even">
              {t.missing.map(({ name, type, match }) =>
                field(
                  t,
                  name,
                  `“${name}” has gone`,
                  match
                    ? `“${match.name}” holds the same in ${match.share}% of ${many(t.compared, 'row')}.`
                    : `It was read as: ${TYPES[type]}. ${t.compared > 0 ? 'No new column holds the same.' : 'There was nothing to compare the new columns with.'}${mapped(source, t.id, name)}`,
                  [
                    ...t.added
                      .filter((a) => free(t).includes(a) || of(t)[name] === called(a.name))
                      .map((a): [string, string] => [called(a.name), `It is now called “${a.name}”`]),
                    [GONE, 'It is no longer there. Stop copying it'],
                  ],
                ),
              )}
              {t.retyped.map(({ name, type, share, now }) =>
                field(
                  t,
                  name,
                  `“${name}” holds something else`,
                  `${share}% of its values do not fit${now.examples.length > 0 ? `. Now it holds values ${such(now.examples)}` : ''}.`,
                  [
                    ['as-now', now.type === type ? 'Read it in the new way' : `Read it as: ${TYPES[now.type]}`],
                    ['as-before', `Keep it as: ${TYPES[type]}. The rest is blank`],
                  ],
                ),
              )}
            </div>
            {free(t).length > 0 && (
              <NewColumns
                columns={free(t)}
                why={why}
                chosen={added[t.id] ?? []}
                onChange={(names) => setAdded((now) => ({ ...now, [t.id]: names }))}
              >
                New columns to copy as well
              </NewColumns>
            )}
          </fieldset>
        ))}
        <div className="row">
          <Button kind="primary" type="submit" busy={busy} why={why}>
            Settle and copy
          </Button>
        </div>
      </form>
    </Card>
  );
}

interface NewColumn {
  name: string;
  type: keyof typeof TYPES;
  personal: boolean;
  examples?: string[];
}
function NewColumns(props: {
  columns: NewColumn[];
  chosen: string[];
  onChange: (names: string[]) => void;
  why?: string | undefined;
  children: ReactNode;
}) {
  const { chosen, onChange } = props;
  return (
    <fieldset className="stack sm">
      <legend className="lab">{props.children}</legend>
      {props.columns.map((c) => (
        <Checkbox
          key={c.name}
          checked={chosen.includes(c.name)}
          disabled={Boolean(props.why)}
          onChange={(on) => onChange(on ? [...chosen, c.name] : chosen.filter((n) => n !== c.name))}
        >
          <strong className="wrap">{c.name}</strong>{' '}
          <span className="muted small wrap">
            {TYPES[c.type]}
            {c.personal ? ', may hold personal details' : c.examples?.length ? `, ${such(c.examples)}` : ''}
          </span>
        </Checkbox>
      ))}
    </fieldset>
  );
}

/** New columns are noted and nothing more, until somebody wants them (FR-46). */
export function Noted({ source, table, done }: Omit<Part, 'change'> & { table: SourceTable }) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const permitted = useWhy();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const { busy, message, run } = useForm(useRef(null));
  const { added } = table;
  if (added.length === 0) return null;
  const why =
    permitted ??
    (source.status === 'syncing'
      ? 'Wait until this copy has finished.'
      : source.status === 'changed'
        ? 'Settle what changed first.'
        : undefined);
  const file = source.kind === 'file';
  const some = added.slice(0, 4).map((a) => a.name);
  const one = added.length === 1;
  return (
    <div className="row inset">
      <span className="small wrap">
        New in the source and not copied: {some.join(', ')}
        {added.length > some.length && ` and ${added.length - some.length} more`}.
      </span>
      <Button
        small
        why={why}
        onClick={() => {
          setChosen(added.filter((a) => !a.personal).map((a) => a.name));
          setOpen(true);
        }}
      >
        {one ? 'Copy it too' : 'Copy them too'}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`New ${one ? 'column' : 'columns'} in ${table.label}`}
        about={file ? 'Copied from the next file on.' : 'The source is copied again at once.'}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              kind="primary"
              busy={busy}
              why={chosen.length > 0 ? undefined : 'Choose at least one column.'}
              onClick={() =>
                run(async () => {
                  await ask(`${at}/sources/include`, { id: source.id, table: table.id, columns: chosen }, me.token);
                  setOpen(false);
                  say(
                    file
                      ? `${many(chosen.length, 'column')} copied from the next file on`
                      : `${many(chosen.length, 'column')} added, and the source is being copied`,
                  );
                  await done();
                })
              }
            >
              Copy {many(chosen.length, 'column')}
            </Button>
          </>
        }
      >
        <div className="stack">
          {message && <Message tone="bad">{message}</Message>}
          <NewColumns columns={added} chosen={chosen} onChange={setChosen}>
            Columns to copy
          </NewColumns>
        </div>
      </Dialog>
    </div>
  );
}
