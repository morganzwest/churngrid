'use client';
import type { Icon } from './icons.tsx';

/** A few large choices that each lead somewhere, such as the kinds of source. */
export function Pick<T extends string>(props: {
  options: readonly { value: T; title: string; note: string; icon?: Icon }[];
  /** The one that is chosen, where the choice stays in sight. */
  value?: T;
  onPick: (value: T) => void;
}) {
  return (
    <div className="pick">
      {props.options.map(({ icon: Icon, ...o }, i) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={props.value && props.value === o.value}
          onClick={() => props.onPick(o.value)}
          {...(i === 0 ? { 'data-first': true } : {})}
        >
          {Icon && <Icon className="ic" />}
          <b>{o.title}</b>
          <small>{o.note}</small>
        </button>
      ))}
    </div>
  );
}
