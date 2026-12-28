'use client';
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useValue } from './value.ts';

export function Tabs(props: {
  label: string;
  tabs: readonly { id: string; title: string; content: ReactNode }[];
  value?: string;
  onChange?: (id: string) => void;
  /** What was typed in one stays while another is looked at. */
  keep?: boolean;
}) {
  const own = useId();
  const list = useRef<HTMLDivElement>(null);
  const [value, setValue] = useValue(props.value, props.tabs[0]?.id ?? '', props.onChange);
  const at = props.tabs.findIndex((t) => t.id === value);
  const [seen, setSeen] = useState([value]);
  if (!seen.includes(value)) setSeen([...seen, value]);
  const onKeyDown = (e: KeyboardEvent) => {
    const count = props.tabs.length;
    const to = { ArrowRight: (at + 1) % count, ArrowLeft: (at - 1 + count) % count, Home: 0, End: count - 1 }[e.key];
    const tab = to === undefined ? undefined : props.tabs[to];
    if (!tab || to === undefined) return;
    e.preventDefault();
    setValue(tab.id);
    (list.current?.children[to] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="stack">
      <div ref={list} className="tabs" role="tablist" aria-label={props.label} onKeyDown={onKeyDown}>
        {props.tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${own}-${t.id}`}
            aria-selected={t.id === value}
            aria-controls={`${own}-${t.id}-p`}
            tabIndex={t.id === value ? 0 : -1}
            onClick={() => setValue(t.id)}
          >
            {t.title}
          </button>
        ))}
      </div>
      {props.tabs
        .filter((t) => t.id === value || (props.keep && seen.includes(t.id)))
        .map((t) => (
          <div
            key={t.id}
            role="tabpanel"
            id={`${own}-${t.id}-p`}
            aria-labelledby={`${own}-${t.id}`}
            hidden={t.id !== value}
          >
            {t.content}
          </div>
        ))}
    </div>
  );
}
