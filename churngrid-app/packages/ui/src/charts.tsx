'use client';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { nice } from './scale.ts';

/** Every chart is drawn at its real width, shows a value when pointed at, and can be read as a table (FR-7). */
function Frame(props: {
  label: string;
  legend?: readonly { name: string; colour: string }[];
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  draw: (width: number, point: (tip: ReactNode, x: number, y: number) => void, leave: () => void) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const tipBox = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [tip, setTip] = useState<{ content: ReactNode; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const watcher = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  useEffect(() => {
    const t = tipBox.current;
    if (!tip || !t) return;
    if (!t.matches(':popover-open')) t.showPopover();
    t.style.left = `${Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, tip.x + 12))}px`;
    t.style.top = `${tip.y + 16 + t.offsetHeight > innerHeight ? tip.y - t.offsetHeight - 10 : tip.y + 16}px`;
  }, [tip]);
  const point = useCallback((content: ReactNode, x: number, y: number) => setTip({ content, x, y }), []);
  const leave = useCallback(() => setTip(null), []);
  return (
    <div>
      {props.legend && props.legend.length > 1 && (
        <div className="legend">
          {props.legend.map((l) => (
            <span key={l.name}>
              <i style={{ background: l.colour }} />
              {l.name}
            </span>
          ))}
        </div>
      )}
      <div ref={box} className="chart" role="img" aria-label={props.label}>
        {width > 0 && props.draw(width, point, leave)}
      </div>
      {tip && (
        <div ref={tipBox} className="tip" popover="manual">
          {tip.content}
        </div>
      )}
      <details className="more">
        <summary>Show as a table</summary>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table has to be scrolled by keyboard too */}
        {/* biome-ignore lint/a11y/useSemanticElements: a section would need a heading of its own */}
        <div className="scroll" tabIndex={0} role="region" aria-label={`${props.label}, as a table`}>
          <table className="dense">
            <thead>
              <tr>
                {props.columns.map((c, i) => (
                  <th key={c} scope="col" className={i ? 'num' : undefined}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {props.rows.map((row) => (
                <tr key={row[0]}>
                  {row.map((cell, i) => (
                    <td key={props.columns[i]} className={i ? 'num' : undefined}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

const RIGHT = 14;
const TOP = 12;
const BOTTOM = 40;
function Axis(props: {
  ticks: number[];
  y: (v: number) => number;
  left: number;
  width: number;
  write: (v: number) => string;
}) {
  return props.ticks.map((t) => (
    <g key={t}>
      <line x1={props.left} x2={props.width - RIGHT} y1={props.y(t)} y2={props.y(t)} stroke="var(--grid)" />
      <text x={props.left - 8} y={props.y(t) + 4} textAnchor="end">
        {props.write(t)}
      </text>
    </g>
  ));
}

export interface Series {
  name: string;
  /** One of the three chart colours, or `ref` for a comparison. */
  colour: 'c1' | 'c2' | 'c3' | 'ref';
  dashed?: boolean;
  values: readonly number[];
  /** Where a new line begins, because what comes before it cannot be compared. */
  breaks?: readonly number[];
}
/** Values over time, or over anything in order. Each series has one value for each name along the bottom. */
export function LineChart(props: {
  label: string;
  along: readonly string[];
  alongName: string;
  series: readonly Series[];
  /** Shades between two lines, such as a likely range. */
  range?: { name: string; low: readonly number[]; high: readonly number[] };
  write: (value: number) => string;
  height?: number;
}) {
  const { along, series, range, write } = props;
  const height = props.height ?? 220;
  const left = 52;
  const ticks = nice(Math.max(...series.flatMap((s) => s.values), ...(range?.high ?? [])));
  const top = ticks.at(-1) ?? 1;
  return (
    <Frame
      label={props.label}
      legend={series.map((s) => ({ name: s.name, colour: `var(--${s.colour})` }))}
      columns={[
        props.alongName,
        ...series.map((s) => s.name),
        ...(range ? [`${range.name}, low`, `${range.name}, high`] : []),
      ]}
      rows={along.map((name, i) => [
        name,
        ...series.map((s) => write(s.values[i] ?? 0)),
        ...(range ? [write(range.low[i] ?? 0), write(range.high[i] ?? 0)] : []),
      ])}
      draw={(width, point, leave) => {
        const x = (i: number) => left + (along.length < 2 ? 0.5 : i / (along.length - 1)) * (width - left - RIGHT);
        const y = (v: number) => height - BOTTOM - (v / top) * (height - TOP - BOTTOM);
        const path = (points: (readonly [number, number])[], breaks: readonly number[] = []) =>
          points
            .map(([i, v], n) => {
              const at = `${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
              // The line of no length leaves a dot where nothing follows
              return n && !breaks.includes(i) ? `L${at}` : `M${at}${breaks.length > 0 ? 'h0' : ''}`;
            })
            .join('');
        const every = Math.ceil(along.length / Math.max(2, Math.floor((width - left) / 74)));
        return (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            height={height}
            aria-hidden="true"
            onPointerLeave={leave}
            onPointerMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const share = (e.clientX - box.left - left) / (width - left - RIGHT);
              const i = Math.max(0, Math.min(along.length - 1, Math.round(share * (along.length - 1))));
              point(
                <>
                  <b>{along[i]}</b>
                  {series.map((s) => (
                    <div key={s.name}>
                      {s.name}: {write(s.values[i] ?? 0)}
                    </div>
                  ))}
                  {range && (
                    <div>
                      {range.name}: {write(range.low[i] ?? 0)} to {write(range.high[i] ?? 0)}
                    </div>
                  )}
                </>,
                e.clientX,
                e.clientY,
              );
            }}
          >
            <Axis ticks={ticks} y={y} left={left} width={width} write={write} />
            {along.map(
              (name, i) =>
                (along.length - 1 - i) % every === 0 && (
                  <text
                    key={name}
                    x={x(i)}
                    y={height - BOTTOM + 17}
                    textAnchor={x(i) > width - 40 ? 'end' : x(i) < left + 20 ? 'start' : 'middle'}
                  >
                    {name}
                  </text>
                ),
            )}
            <text x={(left + width - RIGHT) / 2} y={height - 4} textAnchor="middle">
              {props.alongName}
            </text>
            {range && (
              <path
                d={`${path([...range.high.map((v, i) => [i, v] as const), ...range.low.map((v, i) => [i, v] as const).reverse()])}Z`}
                fill="var(--c1)"
                fillOpacity={0.22}
              />
            )}
            {series.map((s) => (
              <path
                key={s.name}
                d={path(
                  s.values.map((v, i) => [i, v] as const),
                  s.breaks,
                )}
                fill="none"
                stroke={`var(--${s.colour})`}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={s.dashed ? '6 4' : undefined}
              />
            ))}
            {/* Makes the whole plot answer to the pointer, and not only the lines */}
            <rect x={left} y={0} width={width - left - RIGHT} height={height - BOTTOM} fill="transparent" />
          </svg>
        );
      }}
    />
  );
}

/** Amounts to compare side by side. */
export function ColumnChart(props: {
  label: string;
  alongName: string;
  valueName: string;
  data: readonly { name: string; value: number }[];
  write: (value: number) => string;
  height?: number;
}) {
  const { data, write } = props;
  const height = props.height ?? 200;
  const left = 52;
  const ticks = nice(Math.max(...data.map((d) => d.value)));
  const top = ticks.at(-1) ?? 1;
  return (
    <Frame
      label={props.label}
      columns={[props.alongName, props.valueName]}
      rows={data.map((d) => [d.name, write(d.value)])}
      draw={(width, point, leave) => {
        const each = (width - left - RIGHT) / data.length;
        const bar = Math.min(24, each - 3);
        const y = (v: number) => height - BOTTOM - (v / top) * (height - TOP - BOTTOM);
        const every = Math.ceil(data.length / Math.max(2, Math.floor((width - left) / 58)));
        return (
          <svg viewBox={`0 0 ${width} ${height}`} height={height} aria-hidden="true" onPointerLeave={leave}>
            <Axis ticks={ticks} y={y} left={left} width={width} write={write} />
            {data.map((d, i) => {
              const x = left + each * i + (each - bar) / 2;
              const tall = height - BOTTOM - y(d.value);
              const r = Math.min(4, tall);
              return (
                <g
                  key={d.name}
                  onPointerMove={(e) =>
                    point(
                      <>
                        <b>{d.name}</b>
                        <div>{write(d.value)}</div>
                      </>,
                      e.clientX,
                      e.clientY,
                    )
                  }
                >
                  <path
                    d={`M${x} ${height - BOTTOM}V${y(d.value) + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${height - BOTTOM}z`}
                    fill="var(--c1)"
                  />
                  <rect x={left + each * i} y={TOP} width={each} height={height - TOP - BOTTOM} fill="transparent" />
                  {i % every === 0 && (
                    <text x={x + bar / 2} y={height - BOTTOM + 17} textAnchor="middle">
                      {d.name}
                    </text>
                  )}
                </g>
              );
            })}
            <text x={(left + width) / 2} y={height - 4} textAnchor="middle">
              {props.alongName}
            </text>
          </svg>
        );
      }}
    />
  );
}

/** What raised or lowered one score. Red raises the risk and blue lowers it, and the sign says so too. */
export function Reasons(props: {
  items: readonly { name: string; value: string; points: number }[];
  footnote?: ReactNode;
}) {
  const most = Math.max(0.01, ...props.items.map((i) => Math.abs(i.points)));
  return (
    <div>
      <div className="why">
        {props.items.map((i) => (
          <div key={i.name}>
            <span>
              {i.name}
              <small>{i.value}</small>
            </span>
            <span className="t" aria-hidden="true">
              <i
                className={i.points < 0 ? 'neg' : undefined}
                style={{ [i.points < 0 ? 'right' : 'left']: '50%', width: `${(Math.abs(i.points) / most) * 49}%` }}
              />
            </span>
            <span className="v">
              {i.points < 0 ? '−' : '+'}
              {Math.abs(i.points).toFixed(1)}
            </span>
          </div>
        ))}
      </div>
      {props.footnote && <p className="hint">{props.footnote}</p>}
    </div>
  );
}

/** Amounts of the same kind, the largest first, each with its name in full. */
export function Bars(props: { items: readonly { name: string; value: number }[]; write: (value: number) => string }) {
  const most = Math.max(...props.items.map((i) => i.value)) || 1;
  return (
    <ul className="hbars">
      {props.items.map((i) => (
        <li key={i.name}>
          <span className="wrap">{i.name}</span>
          <span className="b" aria-hidden="true">
            <i style={{ width: `${(100 * i.value) / most}%` }} />
          </span>
          <span className="v">{props.write(i.value)}</span>
        </li>
      ))}
    </ul>
  );
}
