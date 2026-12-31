import type { Permission } from './permissions.ts';

/** What somebody can choose to get by email or not. In the console they see all of it. */
export const NOTICE_GROUPS = {
  sources: 'A source stops syncing or its columns change',
  names: 'New spellings of names wait for approval',
  versions: 'Training ends, or a version needs approval, was decided on or has to be replaced',
  scores: 'Scoring everyone does not finish',
  webhooks: 'ChurnGrid paused a webhook',
  jev: 'Jev reached its monthly limit or refused the key',
  privacy: 'Erasing a record is done, or did not finish',
  reports: 'A monthly report is ready, or could not be made',
} as const;
export type NoticeGroup = keyof typeof NOTICE_GROUPS;
/** Everything that somebody can choose to get by email from an organisation or not. */
export const MAIL_GROUPS = {
  ...NOTICE_GROUPS,
  digest: 'The weekly digest of the records you look after that are at risk',
} as const;
export type MailGroup = keyof typeof MAIL_GROUPS;

interface Notice {
  group: NoticeGroup;
  /** Whoever may do something about it is told, and nobody else sees it. */
  needs: Permission;
  /** It goes on until somebody has put it right. Until then nobody is told a second time. */
  lasts: boolean;
  /** What it says in the console. `about` is a name or a number, and `by` is a person. */
  title: (about: string) => string;
  text: (by: string) => string;
  /** A subject and a sentence. They name nobody and nothing, because an email is easy to forward. */
  email: readonly [string, string];
  /** Where it is put right, inside the workspace. */
  page: (ref: string, about: string) => string;
}
const PAUSED =
  'Every call to it failed for 24 hours. What happens while it is paused is not sent later. Send a test, and resume it once that works.';
const JEV_STOPPED =
  'It reached its monthly limit, or refused the key. New notes count as unknown until it goes on. Connections says which it is.';
const STOPPED = 'A part of the record can still be here. Open Privacy and press Try again.';
const UNSAID =
  'Another ID that is nearly the same has come, and nobody has said whose it is. Search again under Privacy.';
const NO_REPORT = 'The Reports page says why. Once that is put right, it can be made there by hand.';
/** Everything that people are told about (T9.5 in the plan). */
export const NOTICES = {
  'source.failed': {
    group: 'sources',
    needs: 'build',
    lasts: true,
    title: (about) => `The last sync of ${about} failed`,
    text: () => 'Nothing newer arrives until it works again. Its page says why.',
    email: ['The last sync of a source failed', 'Nothing newer arrives until it works again. Its page says why.'],
    page: (ref) => `sources/${ref}`,
  },
  'source.changed': {
    group: 'sources',
    needs: 'build',
    lasts: true,
    title: (about) => `The columns of ${about} have changed`,
    text: () => 'The source is not copied until somebody says on its page what happened to them.',
    email: [
      'The columns of a source have changed',
      'The source is not copied until somebody says on its page what happened to them.',
    ],
    page: (ref) => `sources/${ref}`,
  },
  'names.waiting': {
    group: 'names',
    needs: 'build',
    lasts: false,
    title: (about) => `New names to review in ${about}`,
    text: () => 'Their rows are left out until somebody approves the matches.',
    email: ['New spellings of names wait for approval', 'Their rows are left out until somebody approves the matches.'],
    page: () => 'map',
  },
  'model.ready': {
    group: 'versions',
    needs: 'build',
    lasts: false,
    title: (about) => `Version ${about} is ready to check`,
    text: () => 'See how good it is before it goes live.',
    email: ['A new version is ready to check', 'See how good it is before it goes live.'],
    page: (_, about) => `versions/${about}`,
  },
  'model.failed': {
    group: 'versions',
    needs: 'build',
    lasts: false,
    title: () => 'Training did not finish',
    text: () => 'Nothing was saved. The Train page says why.',
    email: ['Training did not finish', 'Nothing was saved. The Train page says why.'],
    page: () => 'train',
  },
  'model.asked': {
    group: 'versions',
    needs: 'promote',
    lasts: true,
    title: (about) => `Version ${about} needs approval`,
    text: (by) => `Asked by ${by}. Look at the results, then approve or refuse it.`,
    email: [
      'A version needs approval',
      'Somebody asked to put it live. Look at the results, then approve or refuse it.',
    ],
    page: (_, about) => `versions/${about}`,
  },
  'model.asked.untested': {
    group: 'versions',
    needs: 'promote',
    lasts: true,
    title: (about) => `Version ${about} needs approval`,
    text: (by) => `Asked by ${by}. Nobody could test this version. Look at it, then approve or refuse it.`,
    email: [
      'A version needs approval',
      'Somebody asked to put it live. Nobody could test this version. Look at it, then approve or refuse it.',
    ],
    page: (_, about) => `versions/${about}`,
  },
  'model.approved': {
    group: 'versions',
    needs: 'promote',
    lasts: false,
    title: (about) => `Version ${about} was approved`,
    text: (by) => `Approved by ${by}. It went live at once.`,
    email: ['Your version was approved', 'It went live at once.'],
    page: (_, about) => `versions/${about}`,
  },
  'model.refused': {
    group: 'versions',
    needs: 'promote',
    lasts: false,
    title: (about) => `Version ${about} was refused`,
    text: (by) => `Refused by ${by}. The reason is with the version.`,
    email: ['Your version was refused', 'The reason is with the version.'],
    page: (_, about) => `versions/${about}`,
  },
  'model.replace': {
    group: 'versions',
    needs: 'build',
    lasts: false,
    title: (about) => `Version ${about} has to be replaced within 30 days`,
    text: () => 'It learned from a record that has since been erased. Train a new version from today’s data.',
    email: [
      'A version has to be replaced within 30 days',
      'It learned from a record that has since been erased. Train a new version from today’s data.',
    ],
    page: (_, about) => `versions/${about}`,
  },
  'model.overdue': {
    group: 'versions',
    needs: 'promote',
    lasts: false,
    title: (about) => `Version ${about} is still live and should have been replaced`,
    text: () => 'It learned from a record that was erased more than 30 days ago. Put a newer version live.',
    email: [
      'A version that is live should have been replaced',
      'It learned from a record that was erased more than 30 days ago. Put a newer version live.',
    ],
    page: (_, about) => `versions/${about}`,
  },
  'run.failed': {
    group: 'scores',
    needs: 'build',
    lasts: true,
    title: () => 'The last scoring run did not finish',
    text: () => 'No newer scores are shown until one does. The Scoring runs page says why.',
    email: [
      'The last scoring run did not finish',
      'No newer scores are shown until one does. The Scoring runs page says why.',
    ],
    page: () => 'runs',
  },
  'hook.paused': {
    group: 'webhooks',
    needs: 'keys',
    lasts: true,
    title: () => 'A webhook was paused',
    text: () => PAUSED,
    email: ['A webhook was paused', PAUSED],
    page: () => 'developers?tab=webhooks',
  },
  'jev.stopped': {
    group: 'jev',
    needs: 'keys',
    lasts: true,
    title: () => 'Jev reads no more notes',
    text: () => JEV_STOPPED,
    email: ['Jev reads no more notes', JEV_STOPPED],
    page: () => 'connections',
  },
  'erasure.done': {
    group: 'privacy',
    needs: 'privacy',
    lasts: false,
    title: (about) => `${about} is done`,
    text: () => 'The record is erased here. Privacy says what is left for you to do elsewhere.',
    email: ['A record is erased', 'Privacy says what is left for you to do elsewhere.'],
    page: () => 'privacy',
  },
  'erasure.failed': {
    group: 'privacy',
    needs: 'privacy',
    lasts: true,
    title: (about) => `${about} did not finish`,
    text: () => STOPPED,
    email: ['Erasing a record did not finish', STOPPED],
    page: () => 'privacy',
  },
  'erasure.stopped': {
    group: 'privacy',
    needs: 'privacy',
    lasts: false,
    title: (about) => `${about} stopped`,
    text: () => UNSAID,
    email: ['Erasing a record stopped', UNSAID],
    page: () => 'privacy',
  },
  // Only whoever was chosen for it is told
  'report.ready': {
    group: 'reports',
    needs: 'read',
    lasts: false,
    title: (about) => `The ${about} report is ready`,
    text: () => 'Read it here, or download it as a PDF for somebody who has no account.',
    email: ['A monthly report is ready', 'Read it in ChurnGrid, or download it there as a PDF.'],
    page: (ref) => `reports/${ref}`,
  },
  'report.failed': {
    group: 'reports',
    needs: 'build',
    lasts: false,
    title: () => 'The monthly report was not made',
    text: () => NO_REPORT,
    email: ['The monthly report was not made', NO_REPORT],
    page: () => 'reports?tab=monthly',
  },
} as const satisfies Record<string, Notice>;
export type NoticeKind = keyof typeof NOTICES;
/** What a list of notices works with. Each kind by itself has narrower words. */
export const noticeOf = (kind: NoticeKind): Notice => NOTICES[kind];
/** The address of a page, with the question that it is about. Some pages have a tab in theirs. */
export const pageAbout = (page: string, goal: string | null) =>
  goal ? `${page}${page.includes('?') ? '&' : '?'}question=${goal}` : page;

/** What this role may be told about, for the choices that somebody has. */
export const groupsFor = (may: (needs: Permission) => boolean): NoticeGroup[] =>
  (Object.keys(NOTICE_GROUPS) as NoticeGroup[]).filter((g) =>
    Object.values(NOTICES).some(({ group, needs }) => group === g && may(needs)),
  );
