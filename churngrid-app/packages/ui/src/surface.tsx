import type { ComponentType, ReactNode } from 'react';
import { CircleAlert, CircleCheck, type Icon, Info, TriangleAlert } from './icons.tsx';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'acc';

/** The title of a screen, what it is for, and what can be done there. */
export function Head(props: { title: string; children?: ReactNode; actions?: ReactNode; above?: ReactNode }) {
  return (
    <div className="head">
      <div>
        {props.above && <div className="crumb">{props.above}</div>}
        <h1 tabIndex={-1}>{props.title}</h1>
        {props.children && <p>{props.children}</p>}
      </div>
      {props.actions && <div className="row">{props.actions}</div>}
    </div>
  );
}

export function Card(props: {
  title?: string;
  about?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  /** For a table or a list that reaches the edges. */
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={props.flush ? 'card flush' : 'card'} aria-label={props.title}>
      {props.title && (
        <header>
          <div>
            <h2>{props.title}</h2>
            {props.about && <p>{props.about}</p>}
          </div>
          {props.actions && <div className="row">{props.actions}</div>}
        </header>
      )}
      {props.children}
      {props.footer && <footer>{props.footer}</footer>}
    </section>
  );
}

/** Colour never stands alone: a badge always has words, and usually an icon. */
export function Badge(props: {
  tone?: Tone;
  icon?: Icon;
  /** Shows only the icon, whose shape then has to say it. The words are still read out. */
  only?: boolean;
  children: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <span className={['badge', props.tone, props.only && 'only'].filter(Boolean).join(' ')}>
      {Icon && <Icon className="ic" />}
      {props.only ? <span className="sr">{props.children}</span> : props.children}
    </span>
  );
}

const ICONS = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info, acc: Info };
/** Says what happened and what to do about it. */
export function Message(props: {
  tone: Tone;
  title?: ReactNode;
  children?: ReactNode;
  /** What does not fit in a line of text, such as how far something has got. */
  below?: ReactNode;
  actions?: ReactNode;
}) {
  const Icon = ICONS[props.tone];
  return (
    <div className={`box ${props.tone}`} role={props.tone === 'bad' ? 'alert' : undefined}>
      <Icon className="ic" />
      <div>
        <p>
          {props.title && <strong>{props.title}</strong>}
          {props.title && ' '}
          {props.children}
        </p>
        {props.below}
      </div>
      {props.actions}
    </div>
  );
}

/** A list with nothing in it says what to do next (FR-2). */
export function Empty(props: { icon: Icon; title: string; children: ReactNode; actions?: ReactNode }) {
  const Icon = props.icon;
  return (
    <div className="empty">
      <Icon className="ic" />
      <p className="title">{props.title}</p>
      <p>{props.children}</p>
      {props.actions && <div className="row centre">{props.actions}</div>}
    </div>
  );
}

export function KeyValues(props: { items: readonly (readonly [name: string, value: ReactNode])[] }) {
  return (
    <dl className="kv">
      {props.items.map(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={`${name} value`}>{value}</dd>])}
    </dl>
  );
}

/** Key figures in one line, for a page where the list below matters more. */
export function Strip(props: { items: readonly { name: string; value: ReactNode }[] }) {
  return (
    <p className="strip">
      {props.items.map((i) => (
        <span key={i.name}>
          <b>{i.value}</b> {i.name}
        </span>
      ))}
    </p>
  );
}

/** The few figures at the top of a screen. */
export function Figures(props: { items: readonly { name: string; value: ReactNode; note?: ReactNode }[] }) {
  return (
    <dl className="kpis">
      {props.items.map((i) => (
        <div key={i.name}>
          <dt>{i.name}</dt>
          <dd>
            <div className="v">{i.value}</div>
            {i.note && <div className="d">{i.note}</div>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** How far a long task has got. */
export function Progress(props: { percent: number; label: string }) {
  const percent = Math.min(100, Math.max(0, Math.round(props.percent)));
  return (
    <div
      className="meter"
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <i style={{ width: `${percent}%` }} />
    </div>
  );
}

/** What something was made from, one step after another. The last is what the page is about. */
export function Flow(props: {
  link: ComponentType<{ href: string; children: ReactNode }>;
  steps: readonly { name: string; what: string; note: string; href?: string }[];
}) {
  const Link = props.link;
  return (
    <ol className="flow">
      {props.steps.map((s, i) => {
        const inside = (
          <>
            <small>{s.name}</small>
            <strong>{s.what}</strong>
            <small>{s.note}</small>
          </>
        );
        return (
          <li key={s.name} aria-current={i === props.steps.length - 1 ? 'step' : undefined}>
            {s.href ? <Link href={s.href}>{inside}</Link> : <div>{inside}</div>}
          </li>
        );
      })}
    </ol>
  );
}
