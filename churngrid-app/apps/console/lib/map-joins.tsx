'use client';
import type { Join } from '@churngrid/contract';
import { Badge, Button, Card, Dropdown, Field, Toggle } from '@churngrid/ui';
import { CircleAlert, Clock, Plus, Users } from '@churngrid/ui/icons';
import type { Change, MapPage, MapTable } from './map.ts';
import { many, number, share } from './sources.ts';

interface Part {
  page: MapPage;
  why: string | undefined;
  change: (change: Change) => void;
  add: (table: string) => void;
  review: (table: string) => void;
}
/** The tables that say more about each record, and how their rows find it (FR-52, FR-113 to FR-115). */
export function Joins({ page, why, change, add, review }: Part) {
  const { map, tables, goal, working, refused } = page;
  if (!map) return null;
  const { noun } = goal.question;
  const finding = new Set(working?.finding);
  const others = tables.filter((t) => t.id !== map.main && !map.joins.some((j) => j.table === t.id));
  const main = tables.find((t) => t.id === map.main);
  return (
    <Card
      title="Joined tables"
      about={`Rows about each ${noun}, matched on any ID the two tables share, or on names you approve. Rows with a date count only if they come before the reference date.`}
      flush
    >
      <div className="list wrap">
        {map.joins.map((j) => {
          const table = tables.find((t) => t.id === j.table);
          return table && main ? (
            <JoinRow key={j.table} {...{ page, why, change, add, review }} join={j} table={table} main={main} />
          ) : null;
        })}
        {others.map((t) => (
          <div key={t.id}>
            <div className="grow">
              <strong className="wrap">{t.label}</strong>
              <div className="muted small" role="status">
                {finding.has(t.id)
                  ? `Looking for an ID or a name that says which ${noun} each row is about…`
                  : refused.includes(t.id)
                    ? `It cannot be joined yet. No column holds an ID of “${main?.label}”, and too few names are the same. Copy it again with a column that says which ${noun} each row is about.`
                    : `Not joined. ${many(t.rows, 'row')} from ${t.source}.`}
              </div>
            </div>
            <Button small icon={Plus} why={why} busy={finding.has(t.id)} onClick={() => add(t.id)}>
              Join<span className="sr"> {t.label}</span>
            </Button>
          </div>
        ))}
        {tables.length < 2 && (
          <p className="muted">There is no other table yet. Add another source to join its tables.</p>
        )}
      </div>
    </Card>
  );
}

function JoinRow({
  page,
  join: j,
  table,
  main,
  why,
  change,
  review,
}: Part & { join: Join; table: MapTable; main: MapTable }) {
  const { map, goal, problems, working } = page;
  const { noun, nouns } = goal.question;
  const counted = page.joins[j.table]?.counted;
  const names = counted?.names;
  const said = () => {
    if (!counted) return working ? 'Counting the rows that match…' : 'Not counted';
    if (counted.rows === 0) return 'This table has no rows';
    if (names) {
      const all = names.yes + names.no + names.wait;
      return `${number(names.yes)} of ${many(all, 'name')} approved, covering ${share(counted.found, counted.rows).toLowerCase()} of ${many(counted.rows, 'row')}`;
    }
    const some = [`${share(counted.found, counted.rows)} of ${many(counted.rows, 'row')} find their ${noun}`];
    if (counted.tidied > 0) some.push(`${number(counted.tidied)} of them only after tidying IDs`);
    const shared =
      counted.shared > 0 &&
      `. ${many(counted.shared, 'ID')} ${counted.shared === 1 ? 'belongs' : 'belong'} to more than one ${noun}, so rows with ${counted.shared === 1 ? 'it' : 'them'} are left out`;
    return `${some.join(', ')}${shared || ''}`;
  };
  const keys = [...new Set([...(page.main?.keys ?? []), ...(j.by === 'id' ? [j.main] : [])])];
  const set = (what: string) => (column: string) => change({ set: what, table: j.table, column: column || null });
  return (
    <div className="join">
      <Toggle
        hideLabel
        checked={j.on}
        disabled={Boolean(why)}
        onChange={(on) => change({ set: 'join-on', table: j.table, on })}
      >
        Use {table.label}
      </Toggle>
      <div className="grow">
        <strong className="wrap">{table.label}</strong>
        <div className="muted small" role="status">
          {said()}
          {!counted && working && <span aria-hidden="true"> {Math.round(working.progress)}%</span>}
        </div>
        <div className="row tight">
          {problems[j.table] && (
            <Badge tone="bad" icon={CircleAlert}>
              {names ? 'Too many names' : 'Too few rows match'}
            </Badge>
          )}
          {names && names.wait > 0 && (
            <Badge tone="warn" icon={Clock}>
              {number(names.wait)} to review
            </Badge>
          )}
          {!j.date && counted && (
            <Badge tone="warn" icon={Clock}>
              {counted.single
                ? 'No dates, so past values are not known'
                : `No dates, and several rows for some ${nouns}: shown, not used`}
            </Badge>
          )}
          {j.date && map?.outcome.kind === 'yes_no' && !map.outcome.at && (
            <Badge tone="warn" icon={Clock}>
              The outcome has no date: shown, not used
            </Badge>
          )}
        </div>
      </div>
      {j.by === 'name' && (
        <Button
          small
          icon={Users}
          {...(names && names.wait > 0 ? { kind: 'primary' as const } : {})}
          disabled={!names}
          onClick={() => review(j.table)}
        >
          Review matches<span className="sr"> in {table.label}</span>
        </Button>
      )}
      <div className="fields">
        <Field label={`Column in “${table.label}”`} error={problems[j.table]}>
          <Dropdown
            label={`Column in “${table.label}”`}
            value={j.column}
            why={why}
            options={table.columns.map((c) => c.name)}
            onChange={set('join-column')}
          />
        </Field>
        <Field label={`Matches in “${main.label}”`}>
          <Dropdown
            label={`Matches in “${main.label}”, for “${table.label}”`}
            value={j.main}
            why={why}
            options={[
              ...keys.map((k) => ({ value: k, label: k })),
              ...(map?.name ? [{ value: map.name, label: `${map.name}, by name`, note: 'you approve' }] : []),
            ]}
            onChange={set('join-main')}
          />
        </Field>
        <Field label="Date of each row">
          <Dropdown
            label={`Date of each row in “${table.label}”`}
            value={j.date ?? ''}
            why={why}
            options={[
              { value: '', label: 'No date' },
              ...table.columns.filter((c) => c.type === 'date').map((c) => ({ value: c.name, label: c.name })),
            ]}
            onChange={set('join-date')}
          />
        </Field>
      </div>
    </div>
  );
}
