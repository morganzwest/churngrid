'use client';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './button.tsx';
import { addDays, addMonths, longDay, monthName, readDay, today, weekday, weeksOf, writeDay } from './dates.ts';
import { useField } from './field.tsx';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight } from './icons.tsx';
import { usePopup } from './popup.ts';
import { chosen } from './value.ts';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * A day, typed day first or picked. `onChange` gives `2026-12-26`, an empty string when it is empty, or undefined
 * when what was typed is not a real day.
 */
export function DateField(props: {
  value?: string;
  defaultValue?: string;
  onChange?: (day: string | undefined) => void;
  name?: string;
  disabled?: boolean;
  label?: string;
}) {
  const field = useField(props.label);
  const write = (day: string) => (day ? writeDay(day) : '');
  const [text, setText] = useState(write(props.value ?? props.defaultValue ?? ''));
  const [given, setGiven] = useState(props.value);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Follows the screen when it sets another day, but never rewrites what is being typed
  if (props.value !== given) {
    setGiven(props.value);
    if (props.value !== undefined && props.value !== readDay(text)) setText(write(props.value));
  }
  const day = readDay(text);
  const change = (next: string) => {
    setText(next);
    props.onChange?.(next.trim() ? readDay(next) : '');
  };
  const close = useCallback(() => setOpen(false), []);
  const back = () => {
    close();
    input.current?.focus({ preventScroll: true });
  };
  return (
    <span className="dd cb" ref={wrap}>
      {props.name && <input type="hidden" name={props.name} value={day ?? ''} />}
      <input
        {...field}
        ref={input}
        type="text"
        inputMode="numeric"
        placeholder="DD/MM/YYYY"
        autoComplete="off"
        maxLength={20}
        value={text}
        disabled={props.disabled}
        aria-invalid={field['aria-invalid'] || (text.trim() !== '' && !day && !open) || undefined}
        onChange={(e) => change(e.target.value)}
        onBlur={() => day && setText(writeDay(day))}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown') return;
          e.preventDefault();
          setOpen(true);
        }}
      />
      <button
        type="button"
        className="ddx"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Open the calendar"
        disabled={props.disabled}
        onClick={() => setOpen(!open)}
      >
        <CalendarIcon className="ic" />
      </button>
      {open && (
        <MonthPopup
          anchor={wrap}
          chosen={day}
          close={close}
          back={back}
          choose={(next) => {
            change(writeDay(next));
            back();
            chosen(input.current);
          }}
        />
      )}
    </span>
  );
}

function MonthPopup(props: {
  anchor: React.RefObject<HTMLSpanElement | null>;
  chosen: string | undefined;
  close: () => void;
  back: () => void;
  choose: (day: string) => void;
}) {
  const now = today();
  const [at, setAt] = useState(props.chosen ?? now);
  const popup = useRef<HTMLDivElement>(null);
  const onDay = useRef(true);
  usePopup({ open: true, anchor: props.anchor, popup, close: props.close, size: at.slice(0, 7) });
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves the focus each time another day becomes current
  useEffect(() => {
    if (onDay.current) popup.current?.querySelector<HTMLElement>('td [tabindex="0"]')?.focus({ preventScroll: true });
  }, [at]);
  const go = (next: string, focus: boolean) => {
    onDay.current = focus;
    setAt(next);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === 'Escape') {
      take();
      return props.back();
    }
    if (e.key === 'Tab') {
      // Stays inside until it is closed
      const stops = [...(popup.current?.querySelectorAll<HTMLElement>('button') ?? [])].filter((b) => b.tabIndex === 0);
      const index = stops.indexOf(e.target as HTMLElement);
      take();
      return stops.at(e.shiftKey ? Math.max(index, 0) - 1 : (index + 1) % stops.length)?.focus();
    }
    if (!(e.target as HTMLElement).closest('td')) return;
    const step = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday(at),
      End: 6 - weekday(at),
    }[e.key];
    const page = { PageUp: -1, PageDown: 1 }[e.key];
    if (step === undefined && page === undefined) return;
    take();
    go(page === undefined ? addDays(at, step ?? 0) : addMonths(at, page * (e.shiftKey ? 12 : 1)), true);
  };
  return (
    <div
      ref={popup}
      className="ddp cal"
      popover="manual"
      role="dialog"
      aria-label="Choose a date"
      // Safari gives a pressed button no focus. It goes here then, and not outside, which would close this
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="row apart">
        <Button
          kind="plain"
          small
          icon={ChevronLeft}
          label="Previous month"
          onClick={() => go(addMonths(at, -1), false)}
        />
        <strong aria-live="polite">{monthName(at)}</strong>
        <Button kind="plain" small icon={ChevronRight} label="Next month" onClick={() => go(addMonths(at, 1), false)} />
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the usual grid for a calendar, moved through with arrow keys */}
      <table role="grid" aria-label={monthName(at)}>
        <thead>
          <tr>
            {DAYS.map((d) => (
              <th key={d} scope="col" abbr={d}>
                {d.slice(0, 2)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeksOf(at).map((week) => (
            <tr key={week.find(Boolean)}>
              {week.map((d, i) =>
                d ? (
                  // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: part of the grid above
                  // biome-ignore lint/a11y/useFocusableInteractive: the button inside takes the focus
                  <td key={d} role="gridcell" aria-selected={d === props.chosen}>
                    <button
                      type="button"
                      tabIndex={d === at ? 0 : -1}
                      aria-label={longDay(d)}
                      aria-current={d === now ? 'date' : undefined}
                      onClick={() => props.choose(d)}
                    >
                      {Number(d.slice(8))}
                    </button>
                  </td>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: an empty place in the week has nothing else
                  <td key={i} />
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row apart">
        <Button kind="plain" small onClick={() => props.choose(now)}>
          Today
        </Button>
        <Button kind="plain" small onClick={props.back}>
          Close
        </Button>
      </div>
    </div>
  );
}
