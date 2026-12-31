'use client';
import type { ReactNode } from 'react';
import { Button } from './button.tsx';

export interface Column<T> {
  title: string;
  cell: (row: T) => ReactNode;
  /** Numbers line up on the right. */
  number?: boolean;
  /** Takes a whole line of the card on a phone. */
  wide?: boolean;
  /** What can be done with the row. Shown only on the row somebody points at or reaches with the keyboard. */
  actions?: boolean;
  /** Can be sorted by this name. */
  sort?: string;
}
export interface Sorting {
  by: string;
  down: boolean;
  onSort: (by: string) => void;
}

/** On a phone each row becomes a card, with the column's title beside each value (FR-5). */
export function Table<T>(props: {
  label: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  sorting?: Sorting;
  dense?: boolean;
  onRow?: (row: T) => void;
}) {
  const { sorting, onRow } = props;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table has to be scrolled by keyboard too
    // biome-ignore lint/a11y/useSemanticElements: a section would need a heading of its own
    <div className="scroll" tabIndex={0} role="region" aria-label={props.label}>
      <table className={props.dense ? 'cards dense' : 'cards'}>
        <thead>
          <tr>
            {props.columns.map((c) => {
              const on = sorting && c.sort === sorting.by;
              const name = c.sort;
              return (
                <th
                  key={c.title}
                  scope="col"
                  className={c.number ? 'num' : undefined}
                  aria-sort={on ? (sorting.down ? 'descending' : 'ascending') : undefined}
                >
                  {sorting && name ? (
                    <button type="button" onClick={() => sorting.onSort(name)}>
                      {c.title}
                      {on && <span aria-hidden="true">{sorting.down ? ' ↓' : ' ↑'}</span>}
                    </button>
                  ) : (
                    <span className={c.actions ? 'sr' : undefined}>{c.title}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            // The first cell holds a link or a button for the keyboard. A click anywhere is only a shortcut
            <tr
              key={props.rowKey(row)}
              className={onRow ? 'click' : undefined}
              onClick={(e) => onRow && !(e.target as HTMLElement).closest('a,button,input,label') && onRow(row)}
            >
              {props.columns.map((c, i) => (
                <td
                  key={c.title}
                  className={c.number ? 'num' : c.wide ? 'wide' : c.actions ? 'acts' : undefined}
                  data-l={i === 0 || c.actions ? '' : c.title}
                >
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager(props: { page: number; size: number; total: number; onPage: (page: number) => void }) {
  const { page, size, total } = props;
  if (total <= size) return null;
  const n = (value: number) => value.toLocaleString('en-GB');
  return (
    <div className="pager">
      <span aria-live="polite">
        {n(page * size + 1)} to {n(Math.min(total, (page + 1) * size))} of {n(total)}
      </span>
      <span className="row">
        <Button small why={page === 0 ? 'This is the first page' : undefined} onClick={() => props.onPage(page - 1)}>
          Previous
        </Button>
        <Button
          small
          why={(page + 1) * size >= total ? 'This is the last page' : undefined}
          onClick={() => props.onPage(page + 1)}
        >
          Next
        </Button>
      </span>
    </div>
  );
}
