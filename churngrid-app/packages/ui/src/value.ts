'use client';
import { useState } from 'react';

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
