'use client';
import { type KeyboardEvent, useCallback, useRef, useState } from 'react';
import { useField } from './field.tsx';
import { ChevronDown } from './icons.tsx';
import { List, moved } from './list.tsx';
import { matching, type Option, plain, SEARCH_FROM } from './search.ts';
import { useToast } from './toast.tsx';
import { chosen as sayChosen, useValue } from './value.ts';

/** One choice from a list. More than five options get a search box. A real field underneath keeps forms working. */
export function Dropdown(props: {
  options: readonly (Option | string)[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  disabled?: boolean;
  /** Why it cannot be used. */
  why?: string | undefined;
  label?: string;
}) {
  const say = useToast();
  const off = props.disabled || Boolean(props.why);
  const field = useField(props.label);
  const { id } = field;
  const options = props.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  const [value, setValue] = useValue(
    props.value,
    props.defaultValue ?? (props.placeholder ? '' : (options[0]?.value ?? '')),
    props.onChange,
  );
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const chosen = options.find((o) => o.value === value);
  const searches = options.length > SEARCH_FROM;
  const shown = matching(options, query);
  const close = useCallback(() => setOpen(false), []);
  const back = () => {
    close();
    button.current?.focus({ preventScroll: true });
  };
  const show = (start = '') => {
    if (props.why) say(props.why, 'bad');
    if (off) return;
    setQuery(searches ? start : '');
    setAt(
      start && searches
        ? 0
        : Math.max(
            0,
            options.findIndex((o) => o.value === value),
          ),
    );
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = shown[index];
    if (!option) return;
    back();
    if (option.value === value) return;
    setValue(option.value);
    sayChosen(select.current);
  };
  const jump = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 700 ? '' : typed.current.text) + plain(key), at: now };
    const found = options.findIndex((o) => plain(o.label).startsWith(typed.current.text));
    if (found >= 0) setAt(found);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const { key } = e;
    const letter = key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    const inSearch = e.target !== button.current;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
        take();
        show();
      } else if (letter) {
        take();
        show(key);
        if (!searches) jump(key);
      }
      return;
    }
    if (key === 'Escape') {
      take();
      return back();
    }
    if (key === 'Tab') return back();
    const to = moved(key, at, shown.length, !inSearch || !query);
    if (to !== undefined) {
      take();
      return setAt(to);
    }
    if (key === 'Enter' || (key === ' ' && !inSearch && Date.now() - typed.current.at > 700)) {
      take();
      return shown[at] ? choose(at) : back();
    }
    if (letter && !inSearch) {
      take();
      if (searches) {
        setQuery(query + key);
        setAt(0);
      } else jump(key);
    }
  };
  const { 'aria-label': label, ...rest } = field;
  const name = label ?? props.placeholder ?? 'Options';
  return (
    <span className="dd" ref={wrap}>
      <select
        ref={select}
        name={props.name}
        value={value}
        tabIndex={-1}
        aria-hidden="true"
        disabled={props.disabled}
        onChange={(e) => setValue(e.target.value)}
      >
        {props.placeholder && <option value="">{props.placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        {...rest}
        aria-label={label}
        ref={button}
        type="button"
        role="combobox"
        className="ddb"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-p`}
        aria-activedescendant={open && !searches && shown[at] ? `${id}-o${at}` : undefined}
        aria-disabled={off || undefined}
        title={props.why}
        onClick={() => (open ? back() : show())}
        onKeyDown={onKeyDown}
      >
        <span className={chosen ? 'ddt' : 'ddt ph'}>{chosen?.label ?? props.placeholder}</span>
        <ChevronDown className="ic" />
      </button>
      {open && (
        <List
          id={id}
          name={name}
          anchor={wrap}
          options={shown}
          all={options.length}
          query={query}
          at={at}
          chosen={value}
          onAt={setAt}
          onChoose={choose}
          close={close}
          {...(searches
            ? {
                search: {
                  onKeyDown,
                  onQuery: (q: string) => {
                    setQuery(q);
                    setAt(0);
                  },
                },
              }
            : {})}
        />
      )}
    </span>
  );
}
