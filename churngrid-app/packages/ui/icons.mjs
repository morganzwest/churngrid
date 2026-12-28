// Copies the icons we use out of IBM's Carbon set: node packages/ui/icons.mjs <folder of @carbon/icons>/svg/32
// The package itself is not a dependency, because it reports its use to IBM when it is installed.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const from = process.argv[2];
// Ours on the left, Carbon's on the right
const NAMES = {
  Activity: 'activity',
  Bell: 'notification',
  Box: 'cube',
  Branch: 'branch',
  Calendar: 'calendar',
  Check: 'checkmark',
  ChevronDown: 'chevron--down',
  ChevronLeft: 'chevron--left',
  ChevronRight: 'chevron--right',
  ChevronsUpDown: 'chevron--sort',
  Chip: 'chip',
  Circle: 'radio-button',
  CircleAlert: 'warning',
  CircleCheck: 'checkmark--outline',
  CircleDot: 'radio-button--checked',
  Clock: 'time',
  Code: 'code',
  Company: 'enterprise',
  Compass: 'compass',
  Copy: 'copy',
  Dashboard: 'dashboard',
  Database: 'db2--database',
  Download: 'download',
  Ellipsis: 'overflow-menu--horizontal',
  File: 'document',
  FileUp: 'document--import',
  Filter: 'filter',
  Fingerprint: 'fingerprint-recognition',
  Flag: 'flag',
  Flow: 'flow',
  Growth: 'growth',
  History: 'recently-viewed',
  Info: 'information',
  Inspect: 'search--locate',
  Key: 'password',
  Layers: 'layers',
  Ledger: 'catalog',
  Link: 'link',
  Lock: 'locked',
  LogOut: 'logout',
  Mail: 'email',
  Menu: 'menu',
  Meter: 'meter--alt',
  Mobile: 'mobile',
  Moon: 'asleep',
  Pencil: 'edit',
  Plus: 'add',
  Receipt: 'receipt',
  Recipe: 'data-refinery',
  Refresh: 'renew',
  Save: 'save',
  Scales: 'scales',
  Search: 'search',
  Shield: 'security',
  Sun: 'light',
  Tasks: 'list--checked',
  Trash: 'trash-can',
  TriangleAlert: 'warning--alt',
  Undo: 'undo',
  User: 'user',
  Users: 'user--multiple',
  Webhook: 'webhook',
  X: 'close',
};
/** A bar that is turned round a point, such as a ray of the sun, as its four corners. */
const turned = (tag, d) => {
  const [, angle, cx, cy] = /rotate\(([-\d.]+)[ ,]([-\d.]+)[ ,]([-\d.]+)\)/.exec(tag).map(Number);
  const [, x1, y1, x2, y2] = /^M([\d.]+) ([\d.]+)H([\d.]+)V([\d.]+)H[\d.]+z$/.exec(d).map(Number);
  const [sin, cos] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
  const at = (x, y) =>
    [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos].map((n) => +n.toFixed(2)).join(' ');
  return `M${at(x1, y1)} ${at(x2, y1)} ${at(x2, y2)} ${at(x1, y2)}z`;
};
/** Every shape as one path, so that an icon is a single string. */
const path = (name) => {
  const svg = readFileSync(`${from}/${name}.svg`, 'utf8').replace(/<[^>]*fill="none"[^>]*>/g, '');
  const value = (tag, key) => Number(new RegExp(`\\b${key}="([^"]*)"`).exec(tag)?.[1] ?? 0);
  return [...svg.matchAll(/<(path|circle|rect|polygon)\b[^>]*>/g)]
    .map(([tag, kind], i) => {
      const d = /\bd="([^"]*)"/.exec(tag)?.[1];
      if (/transform=/.test(tag)) return turned(tag, d);
      // It would start where the path before it ended
      if (i > 0 && d?.startsWith('m')) throw new Error(`${name} has to be drawn by hand`);
      if (kind === 'path') return d;
      if (kind === 'polygon') return `M${/points="([^"]*)"/.exec(tag)[1].trim().split(/\s+/).join(' ')}z`;
      if (kind === 'rect')
        return `M${value(tag, 'x')} ${value(tag, 'y')}h${value(tag, 'width')}v${value(tag, 'height')}h-${value(tag, 'width')}z`;
      const r = value(tag, 'r');
      return `M${value(tag, 'cx') - r} ${value(tag, 'cy')}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0z`;
    })
    .join('');
};
const file = new URL('src/icons.tsx', import.meta.url);
writeFileSync(
  file,
  `/* Made by packages/ui/icons.mjs. The drawings are from IBM Carbon, Copyright IBM Corp., under the Apache License 2.0:
   see THIRD-PARTY.md. "Busy" is ours. */
export type Icon = (props: { className?: string }) => React.ReactNode;
const icon =
  (d: string): Icon =>
  ({ className = 'ic' }) => (
    <svg className={className} viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      <path d={d} />
    </svg>
  );

/** A quarter of a ring, to turn round while something is being done. */
export const Busy = icon('M16 2v2a12 12 0 1 0 12 12h2A14 14 0 1 1 16 2z');
${Object.entries(NAMES)
  .map(([ours, theirs]) => `export const ${ours} = icon('${path(theirs)}');`)
  .join('\n')}
`,
);
spawnSync('pnpm', ['exec', 'biome', 'check', '--write', 'packages/ui/src/icons.tsx'], {
  shell: true,
  stdio: 'inherit',
});
