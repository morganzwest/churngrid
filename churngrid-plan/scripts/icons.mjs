// Copies the icons the prototype uses out of IBM's Carbon set: node scripts/icons.mjs <folder of @carbon/icons>/svg/32
import { readFileSync, writeFileSync } from 'node:fs';
const from = process.argv[2];
// The name here on the left, and Carbon's on the right
const NAMES = {
  activity: 'activity', overview: 'dashboard', play: 'play', flow: 'flow', trail: 'catalog', inbox: 'archive', settings: 'settings',
  search: 'search', bell: 'notification', 'chevron-down': 'chevron--down', 'chevron-right': 'chevron--right', 'chevron-left': 'chevron--left',
  'chevrons-up-down': 'chevron--sort', check: 'checkmark', x: 'close', plus: 'add', trash: 'trash-can', copy: 'copy', refresh: 'renew',
  filter: 'filter', ellipsis: 'overflow-menu--horizontal', open: 'launch', user: 'user', users: 'user--multiple', 'log-out': 'logout',
  sun: 'sun', moon: 'asleep', key: 'password', link: 'link', branch: 'branch', clock: 'time', 'circle-check': 'checkmark--outline',
  'circle-x': 'close--outline', 'circle-alert': 'warning', 'triangle-alert': 'warning--alt', send: 'send', message: 'chat', mail: 'email',
  webhook: 'webhook', schedule: 'event--schedule', code: 'code', database: 'db2--database', split: 'direction--fork', approver: 'user--admin',
  chip: 'chip', file: 'document', download: 'download', eye: 'view', 'eye-off': 'view--off', lock: 'locked', company: 'enterprise',
  gauge: 'meter--alt', layers: 'layers', history: 'recently-viewed', save: 'save', suggest: 'data-refinery', menu: 'menu',
  'arrow-left': 'arrow--left', info: 'information', fingerprint: 'fingerprint-recognition', inspect: 'search--locate', growth: 'growth',
  pound: 'currency--pound', 'circle-dot': 'radio-button--checked', circle: 'radio-button', phone: 'phone', receipt: 'receipt', box: 'cube',
  flag: 'flag', chart: 'chart--line', sliders: 'settings--adjust', star: 'star', unlink: 'unlink', cloud: 'cloud', shield: 'security',
  tasks: 'list--checked', 'file-up': 'document--import', scale: 'scales', pencil: 'edit', undo: 'undo', terminal: 'terminal',
  ticket: 'ticket', calendar: 'calendar',
};
const shapes = (name) => {
  const svg = readFileSync(`${from}/${name}.svg`, 'utf8');
  return [...svg.matchAll(/<(path|circle|rect|polygon|ellipse)\b[^>]*>/g)].map(([tag]) => tag.replace(/\s*\/?>$/, '/>')).filter((t) => !/fill="none"/.test(t)).join('');
};
const all = Object.fromEntries(Object.entries(NAMES).map(([ours, theirs]) => [ours, shapes(theirs)]));
// Carbon shows waiting with a picture of its own. This is a quarter of a ring, in the same weight
all.busy = '<path d="M16 2v2a12 12 0 1 0 12 12h2A14 14 0 1 1 16 2z"/>';
writeFileSync(new URL('../prototype/js/icons.js', import.meta.url), `/* Icons: IBM Carbon, Copyright IBM Corp., Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Only the drawings used here, without their frames. "busy" is ours. */\nwindow.ICONS=${JSON.stringify(all)};\n`);
console.log(Object.keys(all).length, 'icons');
