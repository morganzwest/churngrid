'use client';
import { createContext, type ReactNode, useContext, useId } from 'react';

interface Ids {
  id: string;
  describedBy?: string | undefined;
  invalid?: boolean | undefined;
}
const FieldContext = createContext<Ids | null>(null);

/** A label, a control, a hint and an error, joined up for a screen reader. The control inside needs no ID. */
export function Field(props: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | undefined;
  wide?: boolean;
  /** Beside the label, such as the figure of a slider. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const describedBy = [props.hint && `${id}-h`, props.error && `${id}-e`].filter(Boolean).join(' ') || undefined;
  const label = (
    <label className="lab" htmlFor={id}>
      {props.label}
    </label>
  );
  return (
    <div className={props.wide ? 'f wide' : 'f'}>
      {props.aside ? (
        <div className="row apart">
          {label}
          <strong className="num">{props.aside}</strong>
        </div>
      ) : (
        label
      )}
      <FieldContext value={{ id, describedBy, invalid: Boolean(props.error) }}>{props.children}</FieldContext>
      {props.hint && (
        <p className="hint" id={`${id}-h`}>
          {props.hint}
        </p>
      )}
      {props.error && (
        // Read out by itself, because the focus may be in the field already
        <p className="err" id={`${id}-e`} role="alert">
          {props.error}
        </p>
      )}
    </div>
  );
}

/** What a control needs from the field around it. Alone, it needs a `label` of its own. */
export function useField(label?: string) {
  const own = useId();
  const field = useContext(FieldContext);
  return {
    id: field?.id ?? own,
    'aria-label': label,
    'aria-describedby': field?.describedBy,
    'aria-invalid': field?.invalid || undefined,
  };
}
