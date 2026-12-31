'use client';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { nice } from './scale.ts';

/** Every chart is drawn at its real width, shows a value when pointed at, and can be read as a table (FR-7). */
function Frame(props: {
  label: string;
  legend?: readonly { name: string; colour: string }[];
  note?: ReactNode;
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
      {props.note && <p className="hint">{props.note}</p>}
      {tip && (
        <div ref={tipBox} className="tip" popover="manual">
          {tip.content}
        </div>
      )}
      <details className="more">
        <summary>
          Show as a table<span className="sr">: {props.label}</span>
        </summary>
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
  /**
   * Begins the scale just under the lowest value, for changes that nobody would see otherwise. It says so under the chart.
   */
  close?: boolean;
}) {
  const { along, series, range, write } = props;
  const height = props.height ?? 220;
  const left = 52;
  const all = [...series.flatMap((s) => s.values), ...(range?.high ?? []), ...(range?.low ?? [])];
  const ticks = nice(Math.max(...all), props.close ? Math.min(...all) : 0);
  const [bottom = 0] = ticks;
  const top = ticks.at(-1) ?? 1;
  return (
    <Frame
      label={props.label}
      legend={[
        ...series.map((s) => ({ name: s.name, colour: `var(--${s.colour})` })),
        ...(range ? [{ name: range.name, colour: 'color-mix(in srgb, var(--c1) 28%, transparent)' }] : []),
      ]}
      note={bottom > 0 && `The scale starts at ${write(bottom)}, so a change looks larger than it is.`}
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
        const y = (v: number) => height - BOTTOM - ((v - bottom) / (top - bottom)) * (height - TOP - BOTTOM);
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
  /** One of its own colour says which part it belongs to. */
  data: readonly { name: string; value: number; colour?: 'c1' | 'r2' | 'r4' | 'ref' }[];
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
                    fill={`var(--${d.colour ?? 'c1'})`}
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

const LANE = 30;
const ABOVE = 74;
/**
 * What happened over some months, with a line for each kind and a mark for each day. Above them is one figure over the
 * same months. As a table it has one row for each month.
 */
export function LaneChart(props: {
  label: string;
  from: string;
  to: string;
  line: {
    name: string;
    points: readonly { day: string; value: number }[];
    /** Where a new line begins, because what comes before it cannot be compared. */
    breaks: readonly number[];
    limit: { name: string; value: number };
    write: (value: number) => string;
  };
  lanes: readonly { name: string; marks: readonly { day: string; count: number }[] }[];
}) {
  const { line, lanes } = props;
  const from = Date.parse(props.from);
  const span = Date.parse(props.to) - from || 1;
  const write = (day: string, how: Intl.DateTimeFormatOptions) =>
    new Date(day).toLocaleDateString('en-GB', { ...how, timeZone: 'UTC' });
  const months: string[] = [];
  for (
    const at = new Date(`${props.from.slice(0, 7)}-01`);
    at.getTime() <= from + span;
    at.setUTCMonth(at.getUTCMonth() + 1)
  )
    months.push(at.toISOString().slice(0, 7));
  const top = Math.max(line.limit.value * 1.15, ...line.points.map((p) => p.value)) || 1;
  const left = 104;
  const height = ABOVE + lanes.length * LANE + BOTTOM;
  const say = (day: string, name: string, value: string) => (
    <>
      <b>{write(day, { day: 'numeric', month: 'long', year: 'numeric' })}</b>
      <div>
        {name}: {value}
      </div>
    </>
  );
  return (
    <Frame
      label={props.label}
      columns={['Month', `${line.name}, last`, ...lanes.map((l) => l.name)]}
      rows={months.map((month) => {
        const last = line.points.findLast((p) => p.day.startsWith(month));
        const count = (marks: (typeof lanes)[number]['marks']) =>
          marks.filter((m) => m.day.startsWith(month)).reduce((sum, m) => sum + m.count, 0);
        return [
          write(`${month}-01`, { month: 'long', year: 'numeric' }),
          last ? line.write(last.value) : 'None',
          ...lanes.map((l) => count(l.marks).toLocaleString('en-GB')),
        ];
      })}
      draw={(width, point, leave) => {
        const x = (day: string) => left + ((Date.parse(day) - from) / span) * (width - left - RIGHT);
        const y = (value: number) => ABOVE - 12 - (value / top) * (ABOVE - 24);
        const every = Math.ceil(months.length / Math.max(2, Math.floor((width - left) / 64)));
        const mark = (key: string, cx: number, cy: number, r: number, hot: boolean, tip: ReactNode) => (
          <g
            key={key}
            onPointerMove={(e) => point(tip, e.clientX, e.clientY)}
            onPointerDown={(e) => point(tip, e.clientX, e.clientY)}
          >
            <circle cx={cx} cy={cy} r={r} fill={`var(--${hot ? 'c2' : 'c1'})`} />
            <circle cx={cx} cy={cy} r={Math.max(11, r)} fill="transparent" />
          </g>
        );
        return (
          <svg viewBox={`0 0 ${width} ${height}`} height={height} aria-hidden="true" onPointerLeave={leave}>
            <text x={0} y={16}>
              {line.name}
            </text>
            <text x={left - 8} y={y(line.limit.value) + 4} textAnchor="end">
              {line.limit.name}
            </text>
            <line
              x1={left}
              x2={width - RIGHT}
              y1={y(line.limit.value)}
              y2={y(line.limit.value)}
              stroke="var(--ref)"
              strokeDasharray="5 4"
            />
            <line x1={left} x2={width - RIGHT} y1={y(0)} y2={y(0)} stroke="var(--grid)" />
            <path
              d={line.points
                .map(
                  (p, i) =>
                    `${i && !line.breaks.includes(i) ? 'L' : 'M'}${x(p.day).toFixed(1)} ${y(p.value).toFixed(1)}`,
                )
                .join('')}
              fill="none"
              stroke="var(--c1)"
              strokeWidth={2}
            />
            {line.points.map((p) =>
              mark(
                p.day,
                x(p.day),
                y(p.value),
                line.points.length > 60 ? 2 : 3,
                p.value >= line.limit.value,
                say(p.day, line.name, line.write(p.value)),
              ),
            )}
            {lanes.map((lane, i) => {
              const at = ABOVE + LANE * i + LANE / 2;
              return (
                <g key={lane.name}>
                  <text x={0} y={at + 4}>
                    {lane.name.length > 15 ? `${lane.name.slice(0, 14)}…` : lane.name}
                  </text>
                  <line x1={left} x2={width - RIGHT} y1={at} y2={at} stroke="var(--grid)" />
                  {lane.marks.map((m) =>
                    mark(
                      m.day,
                      x(m.day),
                      at,
                      Math.min(8, 3 + Math.sqrt(m.count - 1)),
                      false,
                      say(m.day, lane.name, m.count.toLocaleString('en-GB')),
                    ),
                  )}
                </g>
              );
            })}
            {months.map(
              (month, i) =>
                i > 0 &&
                (months.length - 1 - i) % every === 0 && (
                  <text
                    key={month}
                    x={x(`${month}-01`)}
                    y={height - BOTTOM + 20}
                    textAnchor={x(`${month}-01`) > width - 40 ? 'end' : 'middle'}
                  >
                    {write(`${month}-01`, { month: 'short', year: '2-digit' })}
                  </text>
                ),
            )}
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
      <ul className="why">
        {props.items.map((i) => (
          <li key={i.name}>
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
          </li>
        ))}
      </ul>
      {props.footnote && <p className="hint">{props.footnote}</p>}
    </div>
  );
}

/** Two shares for each of a few things, one bar under the other, such as a group and the one that it is compared with. */
export function Pairs(props: {
  names: readonly [string, string];
  items: readonly { name: string; note: string; values: readonly [number, number] }[];
  write: (value: number) => string;
}) {
  // Room for the figure after the longest bar
  const most = 1.25 * Math.max(...props.items.flatMap((i) => i.values)) || 1;
  return (
    <div>
      <div className="legend" aria-hidden="true">
        {props.names.map((name, i) => (
          <span key={name}>
            <i className={i ? 'striped' : undefined} style={i ? {} : { background: 'var(--c1)' }} />
            {name}
          </span>
        ))}
      </div>
      <ul className="pair">
        {props.items.map((item) => (
          <li key={item.name}>
            <span>
              <strong>{item.name}</strong>
              <small>{item.note}</small>
            </span>
            {props.names.map((name, i) => (
              <span key={name} className="pb">
                <i
                  className={i ? 'striped' : undefined}
                  style={{ width: `${Math.max(0.5, (100 * (item.values[i] ?? 0)) / most)}%` }}
                />
                <span className="sr">{name}: </span>
                <em>{props.write(item.values[i] ?? 0)}</em>
              </span>
            ))}
          </li>
        ))}
      </ul>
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
