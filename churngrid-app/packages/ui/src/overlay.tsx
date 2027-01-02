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

/**
 * The browser's own dialog holds the focus and hides the page behind from a screen reader. Once something was typed or
 * chosen in it, a press beside it and Escape ask first (FR-4). Its own buttons close it at once.
 */
export function Dialog(props: {
  open: boolean;
  /** Left out for something that cannot be shown again. Then only a button of its own puts it away. */
  onClose?: (() => void) | undefined;
  /** It has something to lose that is not in one of its fields, such as a file that was sent. */
  unsaved?: boolean | undefined;
  /** Its fields only change what it shows, so nothing is lost with them. */
  onlyShows?: boolean;
  title: string;
  about?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDialogElement>(null);
  const { open, onClose } = props;
  /** Counts, because a question that is asked again has to come above the dialog again. */
  const [asking, setAsking] = useState(0);
  /** What somebody has typed or chosen in. A field that has gone since, or was sent and replaced, has nothing to lose. */
  const changed = useRef(new Set<Element>());
  const last = useRef<HTMLElement>(null);
  const opener = useRef<Element>(null);
  const unsaved = () => props.unsaved || (!props.onlyShows && [...changed.current].some((field) => field.isConnected));
  const question = () => setAsking((times) => times + 1);
  const leave = () => (unsaved() ? question() : onClose?.());
  const shut = useCallback((dialog: HTMLDialogElement) => {
    dialog.close();
    // One that the browser had closed and that was opened again has forgotten where the focus was
    if (document.activeElement === document.body && opener.current instanceof HTMLElement) opener.current.focus();
    opener.current = null;
  }, []);
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
      // The browser gives the focus to the first button, which is Close
      dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    }
    if (!open) {
      shut(dialog);
      changed.current.clear();
      setAsking(0);
    }
  }, [open, shut]);
  // One that is taken away while it is open closes first, so that the focus goes back to where it was
  useLayoutEffect(() => {
    const dialog = box.current;
    return () => {
      if (dialog) shut(dialog);
    };
  }, [shut]);
  const dialog = (
    <dialog
      ref={box}
      className={props.wide ? 'dialog wide' : 'dialog'}
      aria-labelledby={`${id}-t`}
      aria-describedby={props.about ? `${id}-d` : undefined}
      closedby={onClose ? 'closerequest' : 'none'}
      onClose={(e) => {
        if (!open || e.target !== box.current) return;
        if (onClose && !unsaved()) return onClose();
        // A browser may close it by itself the second time that Escape is pressed, whatever the page says
        const was = last.current;
        box.current.showModal();
        was?.focus();
        if (onClose) question();
      }}
      onCancel={(e) => {
        // A list inside closes first. Only then does Escape reach the dialog
        e.preventDefault();
        if (e.target === box.current && onClose) leave();
      }}
      onFocus={(e) => {
        last.current = e.target;
      }}
      onInput={(e) => {
        // A search only narrows what is shown
        if (!(e.target instanceof HTMLInputElement && e.target.type === 'search'))
          changed.current.add(e.target as Element);
      }}
      onMouseDown={(e) => {
        if (e.target !== box.current) return;
        const r = box.current.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
        // The browser would take the focus away after this, also from the question
        e.preventDefault();
        if (onClose) leave();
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
            {onClose && <Button kind="plain" small icon={X} label="Close" onClick={() => onClose()} />}
          </header>
          {props.children && <div className="body">{props.children}</div>}
          {props.footer && <footer>{props.footer}</footer>}
          <ToastsAloud />
        </>
      )}
    </dialog>
  );
  const stay = () => setAsking(0);
  return (
    <>
      {dialog}
      {open && asking > 0 && onClose && (
        <Dialog
          key={asking}
          open
          onClose={stay}
          title="Close without saving?"
          about="Your changes in this window will be lost."
          footer={
            <>
              <Button data-first onClick={stay}>
                Stay
              </Button>
              <Button
                kind="danger"
                onClick={(e) => {
                  // The question goes first, or the focus would not find its way back to the page
                  e.currentTarget.closest('dialog')?.close();
                  stay();
                  onClose();
                }}
              >
                Close without saving
              </Button>
            </>
          }
        />
      )}
    </>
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
