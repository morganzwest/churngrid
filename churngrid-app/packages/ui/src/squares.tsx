'use client';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';

/** From nothing special to the most. The words beside the picture say what each stands for. */
export type Heat = 0 | 1 | 2 | 3 | 4;
export interface Square {
  id: string;
  name: string;
  heat: Heat;
  /** For whoever points at it or reaches it with the keyboard. */
  lines: readonly string[];
}

/** One square for each, coloured by how much it needs somebody. The arrows go from one to the next. */
export function Squares(props: { label: string; items: readonly Square[]; onOpen: (id: string) => void }) {
  const { items } = props;
  const box = useRef<HTMLDivElement>(null);
  const tipBox = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const tapped = useRef('');
  const [shown, setShown] = useState<{ item: Square; x: number; y: number } | null>(null);
  useEffect(() => {
    const tip = tipBox.current;
    if (!shown || !tip) return;
    if (!tip.matches(':popover-open')) tip.showPopover();
    tip.style.left = `${Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, shown.x))}px`;
    tip.style.top = `${shown.y + 8 + tip.offsetHeight > innerHeight ? shown.y - 34 - tip.offsetHeight : shown.y + 8}px`;
  }, [shown]);
  const place = (target: EventTarget) => {
    const button = (target as HTMLElement).closest<HTMLElement>('button');
    const place = Number(button?.dataset.at ?? Number.NaN);
    return button && items[place] ? { button, place, item: items[place] } : undefined;
  };
  const point = (target: EventTarget) => {
    const on = place(target);
    if (!on) return setShown(null);
    const { left, bottom } = on.button.getBoundingClientRect();
    setShown({ item: on.item, x: left, y: bottom });
  };
  const move = (e: KeyboardEvent) => {
    const across = box.current ? getComputedStyle(box.current).gridTemplateColumns.split(' ').length : 1;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across }[e.key];
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : step === undefined ? undefined : at + step;
    if (e.key === 'Escape') setShown(null);
    if (to === undefined) return;
    e.preventDefault();
    if (to >= 0 && to < items.length) (box.current?.children[to] as HTMLElement | undefined)?.focus();
  };
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset draws its own border and legend */}
      <div
        ref={box}
        className="grid"
        role="group"
        aria-label={props.label}
        onKeyDown={move}
        onPointerOver={(e) => point(e.target)}
        onPointerLeave={() => setShown(null)}
        onFocus={(e) => {
          setAt(place(e.target)?.place ?? 0);
          point(e.target);
        }}
        onBlur={() => setShown(null)}
        onClick={(e) => {
          const on = place(e.target);
          if (!on) return;
          // A finger cannot point at one first, so the first tap only says who it is
          const first = (e.nativeEvent as PointerEvent).pointerType === 'touch' && tapped.current !== on.item.id;
          tapped.current = on.item.id;
          if (first) point(e.target);
          else props.onOpen(on.item.id);
        }}
      >
        {items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            data-at={i}
            className={item.heat ? `r${item.heat}` : undefined}
            tabIndex={i === Math.min(at, items.length - 1) ? 0 : -1}
            aria-label={[item.name, ...item.lines].join(', ')}
          />
        ))}
      </div>
      {shown && (
        <div ref={tipBox} className="tip" popover="manual">
          <b>{shown.item.name}</b>
          {shown.item.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </>
  );
}

/** What each colour stands for. */
export function Ramp(props: { steps: readonly string[] }) {
  return (
    <div className="ramp">
      {props.steps.map((words, i) => (
        <span key={words}>
          <i className={i ? `r${i}` : undefined} />
          {words}
        </span>
      ))}
    </div>
  );
}
