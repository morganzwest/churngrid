'use client';
import { type KeyboardEvent, useCallback, useRef, useState } from 'react';
import { useField } from './field.tsx';
import { ChevronDown } from './icons.tsx';
import { List, moved } from './list.tsx';
import { matching, type Option } from './search.ts';
import { chosen, useValue } from './value.ts';

/** Suggests while typing and accepts anything. For a value that may be new, or one of thousands. */
export function Suggest(props: {
  options: readonly (Option | string)[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
}) {
  const field = useField(props.label);
  const options = props.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  const [value, setValue] = useValue(props.value, props.defaultValue ?? '', props.onChange);
  const [open, setOpen] = useState(false);
  // The arrow shows everything, while typing narrows it
  const [everything, setEverything] = useState(false);
  const [at, setAt] = useState(-1);
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const query = everything ? '' : value;
  const shown = matching(options, query);
  // Nothing to suggest is only said to whoever asks. It would cover what comes next on a small screen
  const visible = open && (shown.length > 0 || everything);
  const close = useCallback(() => setOpen(false), []);
  const show = (all: boolean, first = -1) => {
    setEverything(all);
    setAt(first);
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = shown[index];
    if (!option) return;
    close();
    setValue(option.value);
    chosen(input.current);
    input.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (!visible) {
      // Whatever is still to come would cover the answer
      if (['Enter', 'Escape'].includes(e.key)) close();
      if (e.key !== 'ArrowDown') return;
      take();
      return show(false, 0);
    }
    if (e.key === 'Escape') {
      take();
      return close();
    }
    if (e.key === 'Tab') return close();
    const to = moved(e.key, at, shown.length, false);
    if (to !== undefined) {
      take();
      return setAt(to);
    }
    if (e.key === 'Enter') {
      if (at < 0) return close();
      take();
      choose(at);
    }
  };
  return (
    <span className="dd cb" ref={wrap}>
      <input
        {...field}
        ref={input}
        type="text"
        role="combobox"
        name={props.name}
        value={value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        autoComplete="off"
        maxLength={200}
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={`${field.id}-p`}
        aria-activedescendant={visible && at >= 0 ? `${field.id}-o${at}` : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          // Nothing is picked until the down arrow is pressed, or Enter would replace what was typed
          show(false);
        }}
        onKeyDown={onKeyDown}
        // Suggestions that come after somebody has gone on stay away
        onBlur={() => !visible && close()}
      />
      <button
        type="button"
        className="ddx"
        tabIndex={-1}
        aria-label="Show suggestions"
        disabled={props.disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          input.current?.focus();
          if (visible) close();
          else show(true);
        }}
      >
        <ChevronDown className="ic" />
      </button>
      {visible && (
        <List
          id={field.id}
          name={props.label ?? 'Suggestions'}
          anchor={wrap}
          options={shown}
          all={options.length}
          query={query}
          at={at}
          onAt={setAt}
          onChoose={choose}
          close={close}
        />
      )}
    </span>
  );
}
