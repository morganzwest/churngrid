'use client';
import { type ClipboardEvent, type KeyboardEvent, useId, useRef } from 'react';
import { chosen } from './value.ts';

const DIGITS = [1, 2, 3, 4, 5, 6];

/**
 * A six-digit code, one box for each. A code that is pasted or filled in by the phone spreads over all of them.
 * In a form each box has the same name, so `form.getAll(name).join('')` is the code.
 */
export function CodeBoxes(props: { name: string; label?: string; error?: string | undefined; autoFocus?: boolean }) {
  const group = useRef<HTMLFieldSetElement>(null);
  const errorId = useId();
  const boxes = () => [...(group.current?.querySelectorAll('input') ?? [])];
  const goTo = (at: number) => {
    const box = boxes()[Math.max(0, Math.min(DIGITS.length - 1, at))];
    box?.focus();
    box?.select();
  };
  const spread = (from: number, text: string) => {
    const digits = text.replace(/\D/g, '').slice(0, DIGITS.length - from);
    [...digits].forEach((digit, i) => {
      const box = boxes()[from + i];
      if (box) box.value = digit;
    });
    if (digits) goTo(from + digits.length);
  };
  const typed = (at: number, box: HTMLInputElement) => {
    const digits = box.value.replace(/\D/g, '');
    box.value = digits.slice(0, 1);
    if (digits) spread(at, digits);
  };
  const pressed = (at: number, e: KeyboardEvent<HTMLInputElement>) => {
    const move = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: DIGITS.length - 1 }[e.key];
    const back = e.key === 'Backspace' && !e.currentTarget.value;
    if (move === undefined && !back) return;
    e.preventDefault();
    const before = boxes()[at - 1];
    if (back && before) before.value = '';
    goTo(move ?? at - 1);
  };
  const pasted = (at: number, e: ClipboardEvent) => {
    e.preventDefault();
    // Six digits are the whole code, wherever they are pasted
    const digits = e.clipboardData.getData('text').replace(/\D/g, '');
    spread(digits.length >= DIGITS.length ? 0 : at, digits);
    // From the group, because each box takes this for a digit that was typed in it
    if (digits) chosen(group.current);
  };
  return (
    <div>
      <fieldset
        ref={group}
        className="otp"
        aria-label={props.label ?? 'Six-digit code'}
        aria-describedby={props.error && errorId}
      >
        {DIGITS.map((digit, at) => (
          <input
            key={digit}
            name={props.name}
            inputMode="numeric"
            // The first may be filled with a whole code by the phone
            maxLength={at ? 2 : 6}
            autoComplete={at ? 'off' : 'one-time-code'}
            aria-label={`Digit ${digit}`}
            aria-invalid={props.error ? true : undefined}
            // biome-ignore lint/a11y/noAutofocus: only asked for where the code is the one thing to do
            autoFocus={props.autoFocus && !at}
            data-first={(props.autoFocus && !at) || undefined}
            onInput={(e) => typed(at, e.currentTarget)}
            onKeyDown={(e) => pressed(at, e)}
            onPaste={(e) => pasted(at, e)}
            onFocus={(e) => e.currentTarget.select()}
          />
        ))}
      </fieldset>
      {props.error && (
        <p className="err" id={errorId} role="alert">
          {props.error}
        </p>
      )}
    </div>
  );
}
