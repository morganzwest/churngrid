'use client';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { Button } from './button.tsx';
import { Dropdown } from './dropdown.tsx';
import { Field } from './field.tsx';
import { Filter, X } from './icons.tsx';
import { usePopup } from './popup.ts';
import type { Option } from './search.ts';

export interface FilterChoice {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The first one means that nothing is left out. */
  options: readonly Option[];
}

/** One button for every filter of a list, and a chip for each one in use. `children` is the search box. */
export function Filters(props: { filters: readonly FilterChoice[]; onClear: () => void; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopup({ open, anchor: box, popup: panel, close, size: props.filters });
  const button = () => box.current?.querySelector<HTMLButtonElement>(':scope > .btn')?.focus({ preventScroll: true });
  const back = () => {
    close();
    button();
  };
  const used = props.filters.filter((f) => f.value !== '' && f.value !== f.options[0]?.value);
  return (
    <div className="filters inset">
      {props.children}
      <span className="fbox" ref={box}>
        <Button icon={Filter} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          Filter
        </Button>
        {open && (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its own border and legend
          <div
            ref={panel}
            id={id}
            className="fpanel"
            popover="manual"
            role="group"
            aria-label="Filters"
            // Safari gives a pressed button no focus. It goes here then, and not outside, which would close this
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape') back();
            }}
          >
            {props.filters.map((f) => (
              <Field key={f.label} label={f.label}>
                <Dropdown value={f.value} onChange={f.onChange} options={f.options} />
              </Field>
            ))}
            <div className="row apart">
              <Button kind="plain" small disabled={!used.length} onClick={props.onClear}>
                Clear all
              </Button>
              <Button small onClick={back}>
                Done
              </Button>
            </div>
          </div>
        )}
      </span>
      {used.map((f) => {
        const name = f.options.find((o) => o.value === f.value)?.label ?? f.value;
        return (
          <span key={f.label} className="chip">
            <span>{name}</span>
            <button
              type="button"
              aria-label={`Remove the filter ${f.label}: ${name}`}
              onClick={() => {
                f.onChange(f.options[0]?.value ?? '');
                button();
              }}
            >
              <X />
            </button>
          </span>
        );
      })}
    </div>
  );
}
