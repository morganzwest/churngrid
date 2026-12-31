import { can, type Value, whoCan } from '@churngrid/contract';
import { addDays, Button, Card, DateField, Dropdown, Field, Message, Suggest, TextField, today } from '@churngrid/ui';
import { Plus, X } from '@churngrid/ui/icons';
import { type Dispatch, type SetStateAction, useRef } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, goTo, Refused, useForm } from '../../../../lib/ask.ts';
import { useHere } from '../../../../lib/inside.tsx';
import type { OneScore, ScoreOnePage, SentColumn } from '../../../../lib/scores.tsx';
import { number } from '../../../../lib/sources.ts';

type Values = Record<string, string>;
interface Typed {
  own: Values;
  /** By the name of their table. */
  rows: Record<string, { key: number; values: Values }[]>;
}
export const empty: Typed = { own: {}, rows: {} };
/** What a date field holds while it is not a real day. */
const NO_DAY = '?';
const nameOf = (table: string, row: number, column: string) => `${table} row ${row}: ${column}`;

/** Somebody who is in no source yet, or not as they are now. */
export function NewRecord(props: {
  page: ScoreOnePage;
  typed: Typed;
  setTyped: Dispatch<SetStateAction<Typed>>;
  onAnswer: (answer: OneScore) => void;
}) {
  const { me, organisation } = useHere();
  const at = useAt();
  const { typed, setTyped, page } = props;
  const { goal, columns, tables } = page;
  const { noun } = goal.question;
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const something = Object.values(typed.own).some(Boolean) || Object.values(typed.rows).some((r) => r.length > 0);
  const start = (own: Values) => {
    clear();
    setTyped({ own, rows: {} });
  };
  const change = (table: string, work: (rows: Typed['rows'][string]) => Typed['rows'][string]) =>
    setTyped((all) => ({ ...all, rows: { ...all.rows, [table]: work(all.rows[table] ?? []) } }));
  const send = async () => {
    const rowsOf = (name: string) => typed.rows[name] ?? [];
    const wrong = [
      ...badDays(typed.own, (c) => c),
      ...tables.flatMap((t) => rowsOf(t.name).flatMap((r, i) => badDays(r.values, (c) => nameOf(t.name, i + 1, c)))),
    ];
    if (wrong.length > 0) throw new Refused({ status: 422, detail: '', errors: wrong });
    const sent = {
      record: asSent(columns, typed.own),
      related: Object.fromEntries(
        tables
          .filter((t) => rowsOf(t.name).length > 0)
          .map((t) => [t.name, rowsOf(t.name).map((r) => asSent(t.columns, r.values))]),
      ),
    };
    try {
      props.onAnswer(await ask<OneScore>(`${at}/score`, { goal: goal.id, sent }, me.token));
    } catch (e) {
      throw e instanceof Refused ? besideRows(e) : e;
    }
  };
  return (
    <Card>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(send);
        }}
      >
        <p className="hint">Leave empty what you do not know. It counts as unknown.</p>
        <div className="fields">
          {columns.map((c) => (
            <Field key={c.name} label={c.name} error={faults[c.name]}>
              <Control
                column={c}
                name={c.name}
                value={typed.own[c.name] ?? ''}
                onChange={(v) => setTyped((all) => ({ ...all, own: { ...all.own, [c.name]: v } }))}
              />
            </Field>
          ))}
        </div>
        {tables.map((t) => {
          const rows = typed.rows[t.name] ?? [];
          return (
            <fieldset key={t.name} className="stack">
              <legend>{t.name}</legend>
              {rows.length === 0 && (
                <p className="hint">
                  {t.dated && !t.byName
                    ? `Without any rows, this ${noun} counts as having none.`
                    : 'Without any rows, the facts about them are unknown.'}
                </p>
              )}
              {rows.map((r, i) => (
                <fieldset key={r.key} aria-label={`${t.name} row ${i + 1}`} className="row top">
                  <div className="fields grow">
                    {t.columns.map((c) => {
                      const name = nameOf(t.name, i + 1, c.name);
                      return (
                        <Field key={c.name} label={c.name} error={faults[name]}>
                          <Control
                            column={c}
                            name={name}
                            value={r.values[c.name] ?? ''}
                            onChange={(v) =>
                              change(t.name, (all) =>
                                all.map((x) => (x.key === r.key ? { ...x, values: { ...x.values, [c.name]: v } } : x)),
                              )
                            }
                          />
                        </Field>
                      );
                    })}
                  </div>
                  <Button
                    kind="plain"
                    icon={X}
                    label={`Remove row ${i + 1} of ${t.name}`}
                    onClick={() => {
                      // What was wrong is known by the number of the row, and those below move up
                      clear();
                      change(t.name, (all) => all.filter((x) => x.key !== r.key));
                    }}
                  />
                </fieldset>
              ))}
              <div className="row">
                <Button
                  small
                  icon={Plus}
                  onClick={() => {
                    change(t.name, (all) => [...all, { key: 1 + Math.max(0, ...all.map((x) => x.key)), values: {} }]);
                    const its = nameOf(t.name, rows.length + 1, '');
                    // Once it is there, above this button
                    requestAnimationFrame(() =>
                      goTo(
                        [...(form.current?.elements ?? [])].find((e) => (e as HTMLInputElement).name.startsWith(its)),
                      ),
                    );
                  }}
                >
                  Add a row<span className="sr"> to {t.name}</span>
                </Button>
              </div>
            </fieldset>
          );
        })}
        {message && <Message tone="bad">{message}</Message>}
        <div className="row">
          <Button
            type="submit"
            kind="primary"
            busy={busy}
            why={can(organisation.role, 'act') ? undefined : whoCan('act')}
          >
            Score
          </Button>
          <Button
            why={something ? 'Clear what you entered first.' : undefined}
            onClick={() => {
              start(example(page));
            }}
          >
            Fill in an example
          </Button>
          <Button kind="plain" onClick={() => start({})}>
            Clear
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Control(props: { column: SentColumn; name: string; value: string; onChange: (value: string) => void }) {
  const { column, name, value, onChange } = props;
  const { type, low, high, values } = column;
  if (type === 'date')
    return (
      <DateField name={name} {...(value === NO_DAY ? {} : { value })} onChange={(day) => onChange(day ?? NO_DAY)} />
    );
  if (type === 'yes_no')
    return (
      <Dropdown
        name={name}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: 'Not known' },
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]}
      />
    );
  if (values.length > 0) return <Suggest name={name} value={value} onChange={onChange} options={values} />;
  return (
    <TextField
      name={name}
      value={value}
      onChange={onChange}
      {...(type === 'number' ? { inputMode: 'decimal' } : {})}
      {...(low !== null && high !== null && low < high ? { placeholder: `${number(low)} to ${number(high)}` } : {})}
    />
  );
}

/** As the API takes them. What is no number goes as it is, so that the API can say so. */
function asSent(columns: SentColumn[], typed: Values): Record<string, Value> {
  return Object.fromEntries(
    columns.flatMap(({ name, type }) => {
      const text = (typed[name] ?? '').trim();
      if (!text) return [];
      const figure = Number(text.replace(/^£|,/g, ''));
      return [[name, type === 'yes_no' ? text === 'yes' : type === 'number' && !Number.isNaN(figure) ? figure : text]];
    }),
  );
}
const badDays = (typed: Values, called: (column: string) => string) =>
  Object.entries(typed)
    .filter(([, value]) => value === NO_DAY)
    .map(([column]) => ({ field: called(column), message: 'Enter a real day, such as 14/03/2025.' }));

/** What is wrong in a row says which row in its message, because its field is the name of a column. */
function besideRows({ problem }: Refused): Refused {
  const errors = problem.errors?.map(({ field, message }) => {
    const [, table = '', row, said = message] = /^(.+) row (\d+): (.*)$/.exec(message) ?? [];
    return row ? { field: nameOf(table, Number(row), field), message: said } : { field, message };
  });
  return new Refused({ ...problem, ...(errors ? { errors } : {}) });
}

/** Made up from what the version has seen. */
const example = ({ columns, id }: ScoreOnePage): Values =>
  Object.fromEntries(
    columns
      .filter((c) => c.name !== id)
      .map(({ name, type, low, high, values }) => [
        name,
        type === 'date'
          ? addDays(today(), -400)
          : type === 'number'
            ? String(Math.round(((low ?? 0) + (high ?? 200)) / 2))
            : type === 'yes_no'
              ? 'no'
              : (values[0] ?? 'Example'),
      ]),
  );
