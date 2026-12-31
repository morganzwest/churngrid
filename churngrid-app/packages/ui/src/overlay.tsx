'use client';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { type Icon, X } from './icons.tsx';
import { usePopup } from './popup.ts';
import { ToastsAloud, useToast } from './toast.tsx';

/** The browser's own dialog holds the focus and hides the page behind from a screen reader. */
export function Dialog(props: {
  open: boolean;
  /** Left out for something that cannot be shown again. Then only a button of its own puts it away. */
  onClose?: (() => void) | undefined;
  title: string;
  about?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDialogElement>(null);
  const { open, onClose } = props;
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // The browser gives the focus to the first button, which is Close
      dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    }
    if (!open) dialog.close();
  }, [open]);
  // One that is taken away while it is open closes first, so that the focus goes back to where it was
  useLayoutEffect(() => {
    const dialog = box.current;
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={box}
      className={props.wide ? 'dialog wide' : 'dialog'}
      aria-labelledby={`${id}-t`}
      aria-describedby={props.about ? `${id}-d` : undefined}
      closedby={onClose ? 'closerequest' : 'none'}
      onClose={(e) => {
        // A browser may close it by itself the second time that Escape is pressed, whatever the page says
        if (open && e.target === box.current) onClose ? onClose() : box.current.showModal();
      }}
      onCancel={(e) => {
        // A list inside closes first. Only then does Escape reach the dialog
        e.preventDefault();
        if (e.target === box.current) onClose?.();
      }}
      onMouseDown={(e) => {
        if (e.target !== box.current) return;
        const r = box.current.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose?.();
      }}
    >
      {open && (
        <>
          <header>
            <div>
              <h2 id={`${id}-t`} tabIndex={-1}>
                {props.title}
              </h2>
              {props.about && <p id={`${id}-d`}>{props.about}</p>}
            </div>
            {onClose && <Button kind="plain" small icon={X} label="Close" onClick={onClose} />}
          </header>
          {props.children && <div className="body">{props.children}</div>}
          {props.footer && <footer>{props.footer}</footer>}
          <ToastsAloud />
        </>
      )}
    </dialog>
  );
}

export type MenuItem =
  | {
      label: string;
      /** For items that can say the same. */
      id?: string;
      note?: ReactNode;
      /** Not seen yet. */
      fresh?: boolean;
      icon?: Icon;
      onSelect: () => void;
      /** Why it cannot be chosen. */
      why?: string | undefined;
    }
  | { heading: string }
  /** When there is nothing to choose. */
  | { text: string }
  | 'line';

/** A button that opens a short list of things to do. */
export function Menu({
  items,
  trigger,
  button,
}: {
  items: readonly MenuItem[];
  /** Use one or the other: a normal button, or something of your own that spreads the given props. */
  button?: ButtonProps;
  trigger?: (props: {
    'aria-haspopup': 'menu';
    'aria-expanded': boolean;
    onClick: () => void;
    onKeyDown: (e: KeyboardEvent) => void;
  }) => ReactNode;
}) {
  const id = useId();
  const say = useToast();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopup({ open, anchor: wrap, popup, close });
  const heading = items.find((i) => i !== 'line' && 'heading' in i) as { heading: string } | undefined;
  const rows = () => [...(popup.current?.querySelectorAll('button') ?? [])];
  useEffect(() => {
    if (open) (popup.current?.querySelector('button') ?? popup.current)?.focus();
  }, [open]);
  const back = () => {
    close();
    wrap.current?.querySelector('button')?.focus();
  };
  const props = {
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    onClick: () => setOpen(!open),
    onKeyDown: (e: KeyboardEvent) => {
      if (open || e.key !== 'ArrowDown') return;
      e.preventDefault();
      setOpen(true);
    },
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Tab') return back();
    if (e.key !== 'Escape' && to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (to === undefined) back();
    else all[(to + all.length) % all.length]?.focus();
  };
  return (
    <span ref={wrap} className="menu-wrap">
      {trigger ? trigger(props) : button && <Button {...button} {...props} />}
      {open && (
        <div
          ref={popup}
          className="menu"
          popover="manual"
          role="menu"
          aria-label={heading ? heading.heading : 'Actions'}
          // The focus goes past it, straight to what can be chosen
          aria-describedby={items
            .flatMap((item, i) => (item !== 'line' && 'text' in item ? `${id}-${i}` : []))
            .join(' ')}
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          {items.map((item, i) => {
            // biome-ignore lint/suspicious/noArrayIndexKey: a line has nothing else to go by
            if (item === 'line') return <hr key={i} />;
            if ('heading' in item)
              return (
                <h4 key={item.heading} role="presentation">
                  {item.heading}
                </h4>
              );
            if ('text' in item)
              return (
                <p key={item.text} id={`${id}-${i}`} className="muted">
                  {item.text}
                </p>
              );
            const Icon = item.icon;
            return (
              <button
                key={item.id ?? item.label}
                type="button"
                role="menuitem"
                className={item.note ? 'note' : undefined}
                aria-disabled={item.why ? true : undefined}
                title={item.why}
                onClick={() => {
                  if (item.why) return say(item.why, 'bad');
                  back();
                  item.onSelect();
                }}
              >
                {Icon && <Icon className="ic" />}
                <span>
                  {item.fresh ? <strong>{item.label}</strong> : item.label}
                  {item.fresh && <span className="sr">, unread</span>}
                  {item.note && <small>{item.note}</small>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}
