'use client';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { CircleAlert, CircleCheck, type Icon, X } from './icons.tsx';
import { usePopup } from './popup.ts';

/** The browser gives the focus back to the button that opened a dialog. If that has gone meanwhile, the page has it. */
function keepFocus() {
  if (document.activeElement === document.body)
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
}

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
    if (open || !dialog.open) return;
    dialog.close();
    keepFocus();
  }, [open]);
  // One that is taken away while it is open closes first, so that the focus goes back to where it was
  useLayoutEffect(() => {
    const dialog = box.current;
    return () => {
      if (!dialog?.open) return;
      dialog.close();
      // Once React has taken it away, because React moves the focus itself until then
      queueMicrotask(keepFocus);
    };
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
              <h2 id={`${id}-t`}>{props.title}</h2>
              {props.about && <p id={`${id}-d`}>{props.about}</p>}
            </div>
            {onClose && <Button kind="plain" small icon={X} label="Close" onClick={onClose} />}
          </header>
          {props.children && <div className="body">{props.children}</div>}
          {props.footer && <footer>{props.footer}</footer>}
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
      disabled?: boolean;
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
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopup({ open, anchor: wrap, popup, close });
  const heading = items.find((i) => i !== 'line' && 'heading' in i) as { heading: string } | undefined;
  const rows = () => [...(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
  useEffect(() => {
    if (open) (popup.current?.querySelector<HTMLElement>('button:not(:disabled)') ?? popup.current)?.focus();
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
                disabled={item.disabled || Boolean(item.why)}
                title={item.why}
                onClick={() => {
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

interface Toast {
  id: number;
  text: string;
  bad: boolean;
}
type Say = (text: string, tone?: 'ok' | 'bad') => void;
const ToastContext = createContext<Say>(() => {});
/** Says briefly that something happened. Anything a person has to act on belongs in a message on the page. */
export const useToast = () => useContext(ToastContext);

export function Toasts(props: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const say = useCallback<Say>((text, tone = 'ok') => {
    const id = next.current++;
    setToasts((now) => [...now.slice(-2), { id, text, bad: tone === 'bad' }]);
    setTimeout(() => setToasts((now) => now.filter((t) => t.id !== id)), tone === 'bad' ? 7000 : 4200);
  }, []);
  useEffect(() => {
    const area = box.current;
    if (!area) return;
    // Shown again each time, so that it is above a dialog opened since
    if (area.matches(':popover-open')) area.hidePopover();
    if (toasts.length > 0) area.showPopover();
  }, [toasts]);
  return (
    <ToastContext value={say}>
      {props.children}
      <div ref={box} className="toasts" popover="manual" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.bad ? <CircleAlert className="ic" /> : <CircleCheck className="ic" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
