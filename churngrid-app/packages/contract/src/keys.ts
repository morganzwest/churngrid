/** What an API key may be allowed to do (13.1 in the plan). The API checks it, and the console shows the words. */
export const KEY_PERMISSIONS = {
  'scores:write': 'Score a record',
  'scores:read': 'Read scores and runs',
  'records:write': 'Send new and changed records',
  'models:read': 'Read versions and results',
} as const;
export type KeyPermission = keyof typeof KEY_PERMISSIONS;

/** How many days a key may last (FR-126). */
export const KEY_DAYS = [30, 90, 365] as const;
export type KeyDays = (typeof KEY_DAYS)[number];
