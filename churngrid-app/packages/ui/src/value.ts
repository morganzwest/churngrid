'use client';
import { useState } from 'react';

/**
 * Says that somebody chose something, as the browser does by itself for what is typed. A dialog listens for it.
 */
export const chosen = (field: Element | null): void => {
  field?.dispatchEvent(new Event('input', { bubbles: true }));
};

/** Lets a control be used either way: `value` when the screen holds it, `defaultValue` when the form does. */
export function useValue<T>(value: T | undefined, initial: T, onChange?: (value: T) => void): [T, (next: T) => void] {
  const [own, setOwn] = useState(initial);
  return [
    value === undefined ? own : value,
    (next) => {
      if (value === undefined) setOwn(next);
      onChange?.(next);
    },
  ];
}
