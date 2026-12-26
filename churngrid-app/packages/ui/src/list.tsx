'use client';
import { Check, Search } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { usePopup } from './popup.ts';
import { marked, type Option, SHOW_MOST } from './search.ts';

/** The popup behind both the dropdown and the suggest box. The control that opens it owns the keys. */
export function List(props: {
  id: string;
  name: string;
  anchor: RefObject<HTMLElement | null>;
  options: readonly Option[];
  all: number;
  query: string;
  at: number;
  /** Undefined for a suggest box, which has nothing chosen. */
  chosen?: string;
  search?: { onQuery: (query: string) => void; onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void };
  onAt: (index: number) => void;
  onChoose: (index: number) => void;
  close: () => void;
}) {
  const { id, options, query, at, search } = props;
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const shown = options.slice(0, SHOW_MOST);
  const active = at >= 0 && at < shown.length ? `${id}-o${at}` : undefined;
  usePopup({
    open: true,
    anchor: props.anchor,
    popup,
    close: props.close,
    stretch: search ? 230 : 0,
    size: `${options.length} ${query}`,
  });
  const searches = Boolean(search);
  useEffect(() => {
    // On a phone the keyboard would cover the list, so it waits until the search box is touched
    if (searches && matchMedia('(hover: hover)').matches) find.current?.focus({ preventScroll: true });
  }, [searches]);
  useEffect(() => {
    const row = active ? document.getElementById(active) : null;
    const box = list.current;
    if (!row || !box) return;
    const top = row.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = top + row.offsetHeight - box.clientHeight;
  }, [active]);

  let note: ReactNode = null;
  if (options.length === 0) note = props.all ? `Nothing matches “${query.trim()}”` : 'No suggestions yet';
  else if (options.length > SHOW_MOST)
    note = `Showing ${SHOW_MOST} of ${options.length.toLocaleString('en-GB')}. Type to narrow it down.`;
  return (
    <div ref={popup} className="ddp" popover="manual">
      {search && (
        <div className="ddq">
          <Search className="ic" aria-hidden />
          <input
            ref={find}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={`${id}-p`}
            aria-activedescendant={active}
            aria-label={`Search ${props.name}`}
            placeholder="Search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => search.onQuery(e.target.value)}
            onKeyDown={search.onKeyDown}
          />
        </div>
      )}
      <div ref={list} className="ddl" role="listbox" id={`${id}-p`} aria-label={props.name} hidden={!shown.length}>
        {shown.map((o, i) => {
          const [before, match, after] = marked(o.label, query);
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the control that opened the list handles the keys
            <div
              key={o.value}
              role="option"
              tabIndex={-1}
              id={`${id}-o${i}`}
              aria-selected={o.value === props.chosen}
              className={i === at ? 'at' : undefined}
              onPointerMove={() => i !== at && props.onAt(i)}
              // Keeps the focus where it is, so that the list does not close before the click
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.onChoose(i)}
            >
              <span className="grow">
                {before}
                {match && <mark>{match}</mark>}
                {after}
              </span>
              {o.note && <small>{o.note}</small>}
              {props.chosen !== undefined && <Check className="ic" aria-hidden />}
            </div>
          );
        })}
      </div>
      <p className="ddn" role="status" hidden={!note}>
        {note}
      </p>
    </div>
  );
}

/** Where a key moves to in the list. Undefined when the key is not for moving. */
export function moved(key: string, at: number, shown: number, ends: boolean): number | undefined {
  const count = Math.min(shown, SHOW_MOST);
  if (count === 0) return ['ArrowDown', 'ArrowUp'].includes(key) ? -1 : undefined;
  if (key === 'ArrowDown') return at < 0 ? 0 : (at + 1) % count;
  if (key === 'ArrowUp') return at <= 0 ? count - 1 : at - 1;
  if (key === 'PageDown') return Math.min(count - 1, at + 8);
  if (key === 'PageUp') return Math.max(0, at - 8);
  if (ends && key === 'Home') return 0;
  if (ends && key === 'End') return count - 1;
  return undefined;
}
