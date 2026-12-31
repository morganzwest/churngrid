'use client';
import { type ComponentType, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from './button.tsx';
import { ChevronsUpDown, type Icon, Menu as MenuIcon, Moon, Sun, X } from './icons.tsx';
import { Menu, type MenuItem } from './overlay.tsx';

export function Logo() {
  const squares = [
    [3, 3],
    [9, 3],
    [3, 9],
    [9, 9],
    [3, 15],
    [9, 15],
    [15, 15],
  ];
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {squares.map(([x, y]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width="5" height="5" rx="1.2" fill="currentColor" />
      ))}
      <rect x="17" y="2" width="5" height="5" rx="1.2" fill="#ff7a59" />
    </svg>
  );
}

/** Shows where you are and opens a list of the other places, such as workspaces. */
export function Switcher(props: {
  name: string;
  note: string;
  /** What is chosen here, for a screen reader, where the note does not say it. */
  what?: string;
  items: readonly MenuItem[];
}) {
  return (
    <Menu
      items={props.items}
      trigger={(own) => (
        <button type="button" className="wsbtn" {...own}>
          <span className="grow">
            <b>{props.name}</b>
            <small>{props.note}</small>
            {props.what && <span className="sr">, {props.what}</span>}
          </span>
          <ChevronsUpDown className="ic" />
        </button>
      )}
    />
  );
}

export interface Place {
  title: string;
  href: string;
  icon: Icon;
  /** Something is waiting there. */
  count?: number;
}
type LinkProps = {
  href: string;
  className?: string;
  children: ReactNode;
  onClick?: () => void;
  'aria-current'?: 'page' | 'true' | undefined;
};

/** The frame around every screen after signing in: where you are, where you can go, and light or dark. */
export function Shell(props: {
  groups: readonly { title: string; places: readonly Place[] }[];
  current: string;
  /** The workspace and question switchers. */
  switchers?: ReactNode;
  /** What the page is about, for a phone, where the switchers are behind a button. */
  about?: string | undefined;
  tools?: ReactNode;
  notice?: ReactNode;
  /** The router's own link, so that moving around does not load the page again. */
  link?: ComponentType<LinkProps>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const side = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const Link = props.link ?? ((p: LinkProps) => <a {...p}>{p.children}</a>);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  useEffect(() => {
    if (open) side.current?.querySelector<HTMLElement>('button,a')?.focus();
  }, [open]);
  // Somebody went somewhere, or chose another question
  // biome-ignore lint/correctness/useExhaustiveDependencies: these say when
  useEffect(() => setOpen(false), [props.current, props.about]);
  const placeOf = (p: Place) => p.href.split('?')[0] ?? '';
  return (
    <div className={open ? 'shell nav-open' : 'shell'}>
      <a className="skip" href="#main">
        Skip to the page
      </a>
      <aside ref={side} className="side" aria-label="Menu" onKeyDown={(e) => e.key === 'Escape' && open && close()}>
        <div className="brand">
          <Logo />
          <span className="grow">ChurnGrid</span>
          {open && <Button kind="plain" small icon={X} label="Close the menu" onClick={close} />}
        </div>
        {props.switchers}
        <nav aria-label="Pages">
          {props.groups.map((g) => (
            <div key={g.title}>
              <h2 className="group">{g.title}</h2>
              {g.places.map((p) => (
                <Link
                  key={p.href}
                  href={p.href}
                  // A page of its own underneath still belongs to this place
                  aria-current={
                    placeOf(p) === props.current
                      ? 'page'
                      : props.current.startsWith(`${placeOf(p)}/`)
                        ? 'true'
                        : undefined
                  }
                  onClick={() => setOpen(false)}
                >
                  <p.icon className="ic" />
                  {p.title}
                  {p.count ? (
                    <span className="count">
                      {p.count}
                      <span className="sr"> waiting</span>
                    </span>
                  ) : null}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      {open && <button type="button" className="veil" aria-label="Close the menu" tabIndex={-1} onClick={close} />}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: whoever tabs out of the menu would go on behind it */}
      <div className="main" onFocus={() => open && setOpen(false)}>
        <header className="bar">
          <Button
            ref={opener}
            kind="plain"
            icon={MenuIcon}
            label="Open the menu"
            className="menu-btn"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          />
          <span className="grow about">{props.about}</span>
          {props.tools}
          <ThemeButton />
        </header>
        {props.notice && <div className="notice">{props.notice}</div>}
        <main id="main" className="page" tabIndex={-1}>
          {props.children}
        </main>
      </div>
    </div>
  );
}

/** Runs before the first paint, so that a dark screen never flashes white. Needs the page's nonce. */
export const THEME_SCRIPT = `(()=>{const m=document.cookie.match(/(?:^|; )theme=(light|dark)/);document.documentElement.dataset.theme=m?m[1]:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'})()`;

export type Theme = 'light' | 'dark' | '';
const chosen = (): Theme => (document.cookie.match(/(?:^|; )theme=(light|dark)/)?.[1] as Theme) ?? '';
const deviceIsDark = () => matchMedia('(prefers-color-scheme: dark)');
const watchers = new Set<() => void>();
const paint = () => {
  document.documentElement.dataset.theme = chosen() || (deviceIsDark().matches ? 'dark' : 'light');
  for (const tell of watchers) tell();
};
const watch = (tell: () => void) => {
  watchers.add(tell);
  if (watchers.size === 1) deviceIsDark().addEventListener('change', paint);
  return () => {
    watchers.delete(tell);
    if (watchers.size === 0) deviceIsDark().removeEventListener('change', paint);
  };
};
/** What the person chose, where nothing means "as my device does", and what is on the screen now. */
export function useTheme(): { theme: Theme; dark: boolean; choose: (theme: Theme) => void } {
  const theme = useSyncExternalStore(watch, chosen, () => '' as Theme);
  const dark = useSyncExternalStore(
    watch,
    () => document.documentElement.dataset.theme === 'dark',
    () => false,
  );
  const choose = (next: Theme) => {
    // biome-ignore lint/suspicious/noDocumentCookie: only a colour choice, read by the script above before the page draws
    document.cookie = `theme=${next}; path=/; max-age=${next ? 31536000 : 0}; samesite=lax`;
    paint();
  };
  return { theme, dark, choose };
}

export function ThemeButton() {
  const { dark, choose } = useTheme();
  return (
    <Button
      kind="plain"
      icon={dark ? Sun : Moon}
      label={dark ? 'Use light colours' : 'Use dark colours'}
      onClick={() => choose(dark ? 'light' : 'dark')}
    />
  );
}
