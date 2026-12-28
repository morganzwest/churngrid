/** What can be chosen about the weekly digest (FR-149). */
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
/** In the United Kingdom. None of them is an hour that is skipped or comes twice when the clocks change. */
export const TIMES = ['07:00', '08:00', '09:00', '12:00', '16:00'] as const;
export const LISTED = [3, 5, 10] as const;
export const DIGEST_BANDS = {
  medium: 'Medium and high risk',
  high: 'High risk only',
  all: 'Any risk',
} as const;
export interface DigestSettings {
  on: boolean;
  day: (typeof DAYS)[number];
  time: (typeof TIMES)[number];
  /** Records in each email. */
  many: (typeof LISTED)[number];
  band: keyof typeof DIGEST_BANDS;
  /** Nothing is sent to somebody who has nobody to look at. */
  skip: boolean;
  /** Without names an email has IDs, because it is easy to forward (FR-159). */
  names: boolean;
}
export const FIRST_DIGEST: DigestSettings = {
  ...{ on: false, day: 'Monday', time: '08:00', many: 5, band: 'medium', skip: true, names: true },
};
