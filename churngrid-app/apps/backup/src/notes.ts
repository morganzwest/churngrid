import { isShutOut, type NoteKind, type NoteName } from '@churngrid/storage';

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
/**
 * What `restore` says about what had happened after the moment it went back to. Read from the names of the notes, because
 * nothing here has a key that opens one. Without a list, ChurnGrid waits until somebody has read what to do.
 */
export function since(all: NoteName[] | undefined, last: number): string[] {
  const where = 'docs/RUNNING.md says what to do, under “After a restore”.';
  if (!all)
    return [
      'There is no list of who was erased, removed or shut out after this moment.',
      `ChurnGrid starts, but copies, scores and sends nothing until you say so. ${where}`,
    ];
  const later = all.filter((one) => one.number > last);
  const count = (of: (kind: NoteKind) => boolean) => later.filter((one) => of(one.kind)).length;
  const shut = (what: string) => count((kind) => isShutOut(kind) && kind.startsWith(what));
  return [
    'Written down after this moment:',
    `  ${many(
      count((kind) => kind === 'erasure'),
      'erasure',
      'erasures',
    )}. ChurnGrid does them again when it starts`,
    `  ${many(shut('member-'), 'time', 'times')} that somebody was removed or suspended`,
    `  ${many(shut('key-'), 'API key', 'API keys')} revoked or replaced`,
    `  ${many(shut('token-'), 'directory token', 'directory tokens')} removed`,
    `  ${many(
      count((kind) => kind.startsWith('deletion-')),
      'step',
      'steps',
    )} in deleting a workspace or an organisation`,
    `None of them gets in again until an Owner has decided, on the page Installation. ${where}`,
  ];
}
