'use client';
import { type ComponentPropsWithRef, type CSSProperties, type ReactNode, useId, useRef } from 'react';
import { useField } from './field.tsx';
import { Search, X } from './icons.tsx';
import { useToast } from './toast.tsx';
import { useValue } from './value.ts';

type Kept = 'onChange' | 'value' | 'defaultValue' | 'type' | 'id';
interface TextValue {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  label?: string;
}

export function TextField({
  label,
  onChange,
  type = 'text',
  ...rest
}: TextValue & { type?: 'text' | 'email' | 'password' | 'tel' | 'url' } & Omit<ComponentPropsWithRef<'input'>, Kept>) {
  const field = useField(label);
  return (
    <input
      autoComplete="off"
      maxLength={200}
      {...rest}
      {...field}
      type={type}
      onChange={(e) => onChange?.(e.target.value)}
    />
  );
}

export function TextArea({ label, onChange, ...rest }: TextValue & Omit<ComponentPropsWithRef<'textarea'>, Kept>) {
  const field = useField(label);
  return <textarea maxLength={5000} {...rest} {...field} onChange={(e) => onChange?.(e.target.value)} />;
}

/** Narrows a list. Has a clear button once something is typed. */
export function SearchBox(props: TextValue & { placeholder?: string; name?: string }) {
  const field = useField(props.label);
  const [value, setValue] = useValue(props.value, props.defaultValue ?? '', props.onChange);
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className="srch">
      <Search className="ic" />
      <input
        {...field}
        ref={input}
        type="search"
        name={props.name}
        autoComplete="off"
        maxLength={200}
        placeholder={props.placeholder ?? 'Search'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button
        type="button"
        className="ddx"
        aria-label="Clear the search"
        onClick={() => {
          setValue('');
          input.current?.focus();
        }}
      >
        <X className="ic" />
      </button>
    </span>
  );
}

interface OnOff {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (on: boolean) => void;
  name?: string;
  value?: string;
  disabled?: boolean;
  why?: string | undefined;
  children: ReactNode;
}
/** One that cannot be used can still be reached, and says why. */
const useTick = ({ checked, defaultChecked, onChange, disabled, why }: OnOff) => {
  const say = useToast();
  const off = disabled || Boolean(why);
  return {
    ...(checked === undefined ? { defaultChecked } : { checked }),
    // React says that it has changed even when the click is refused, and the form around it would hear that too
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => (off ? e.stopPropagation() : onChange?.(e.target.checked)),
    onClick: (e: React.MouseEvent) => {
      if (off) e.preventDefault();
      if (why) say(why, 'bad');
    },
    'aria-disabled': off || undefined,
    title: why,
  };
};

/** On or off, at once. Never inside a form that has a Save button. */
export function Toggle(props: Omit<OnOff, 'name' | 'value'> & { hideLabel?: boolean }) {
  return (
    <label className="check">
      {/* biome-ignore lint/a11y/useAriaPropsForRole: a real checkbox already says whether it is on */}
      <input type="checkbox" role="switch" className="sw" {...useTick(props)} />
      <span className={props.hideLabel ? 'sr' : undefined}>{props.children}</span>
    </label>
  );
}

/** Several choices, or agreeing. Waits for the form to be saved. */
export function Checkbox(props: OnOff & { hideLabel?: boolean; error?: string | undefined }) {
  const id = useId();
  const wrong = props.error ? { 'aria-invalid': true, 'aria-describedby': id } : {};
  return (
    <>
      <label className="check">
        <input type="checkbox" name={props.name} value={props.value} {...useTick(props)} {...wrong} />
        <span className={props.hideLabel ? 'sr' : undefined}>{props.children}</span>
      </label>
      {props.error && (
        <p className="err" id={id} role="alert">
          {props.error}
        </p>
      )}
    </>
  );
}

export interface ChoiceOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}
interface OneOf {
  label: string;
  options: readonly ChoiceOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
}
/** One of two to four things worth seeing together. Otherwise use a dropdown. */
export function Choice(props: OneOf & { name?: string }) {
  const field = useField(props.label);
  const [value, setValue] = useValue(props.value, props.defaultValue ?? '', props.onChange);
  return (
    <div className="row" role="radiogroup" {...field}>
      {props.options.map((o) => (
        <label key={o.value} className="check">
          <input
            type="radio"
            name={props.name ?? field.id}
            value={o.value}
            checked={o.value === value}
            disabled={o.disabled}
            onChange={() => setValue(o.value)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/** Changes how something is shown, at once. */
export function Segmented(props: OneOf) {
  const [value, setValue] = useValue(props.value, props.defaultValue ?? props.options[0]?.value ?? '', props.onChange);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its own border and legend
    <div className="seg" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          disabled={o.disabled}
          onClick={() => setValue(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A number where the feel matters more than the figure. Always write the figure beside it, with `aside` on the field. */
export function Slider(props: {
  min: number;
  max: number;
  step?: number;
  value?: number;
  defaultValue?: number;
  onChange?: (value: number) => void;
  name?: string;
  disabled?: boolean;
  label?: string;
  /** How the figure is read out, such as "40%". */
  says?: (value: number) => string;
}) {
  const field = useField(props.label);
  const { min, max } = props;
  const [value, setValue] = useValue(props.value, props.defaultValue ?? min, props.onChange);
  return (
    <input
      {...field}
      type="range"
      name={props.name}
      min={min}
      max={max}
      step={props.step}
      value={value}
      disabled={props.disabled}
      aria-valuetext={props.says?.(value)}
      style={{ '--p': `${(100 * (value - min)) / (max - min || 1)}%` } as CSSProperties}
      onChange={(e) => setValue(Number(e.target.value))}
    />
  );
}
