/** Why company sign-on did not work, by a short word that is safe in an address. The console shows the words. */
export const SIGN_ON_FAULTS = {
  old: 'Sign-on has to begin here, in this browser, and end within ten minutes. Choose Company sign-on to start.',
  off: 'Company sign-on was changed or switched off meanwhile. Start again.',
  provider: 'Your identity provider did not let you in. Ask whoever runs it.',
  unreachable: 'Your identity provider could not be reached. Try again in a minute.',
  shape:
    'Your provider sent an answer that ChurnGrid cannot read. Try again. If it happens again, ask whoever runs it.',
  encrypted:
    'The answer is encrypted. Switch off encryption of assertions at your provider. They always travel over HTTPS.',
  signature:
    'The answer is not signed as it should be. Check the certificate, and that your provider signs the assertion with SHA-256.',
  token:
    'The token is not signed by your provider, or was not made for this sign-in. Check the issuer and the client ID.',
  secret:
    'Your provider refused the client ID, the client secret or the redirect address. A client secret can also run out. Make a new one there, then enter it here.',
  issuer: 'The answer comes from another provider than the one in your settings. Check the entity ID or the issuer.',
  audience: 'The answer was made for another service. Check the entity ID you gave your provider.',
  recipient:
    'The answer was not made for this sign-in or this address. Check the reply address you gave your provider.',
  time: 'The answer is too old or not valid yet. Check the clock of your provider.',
  email: 'The answer holds no single email address. Send one called “email”.',
  spelling: 'The email address holds letters that only look like others. Ask whoever runs your provider to correct it.',
  unverified: 'Your provider says that this email address has not been verified.',
  domain:
    'Your provider sent an email address outside the domains that your organisation has proved. Check which address it sends.',
  company:
    'This account belongs to a company whose main domain is not proved here. Prove the main domain of your Google Workspace too.',
  compares:
    'ChurnGrid went back to an earlier backup, and nobody can join until it has compared that with what happened since. Try again in a few minutes.',
  suspended: 'Your access is suspended. Ask whoever looks after your company’s accounts.',
  invited: 'You are invited with a role that sign-on does not give. Open the link in the invitation first.',
  person: 'You signed in as somebody else. Sign in as the person you are here.',
  fresh:
    'Your provider did not ask you to sign in again, or does not say when you did. Sign out there and try again. If that does not help, ask an Owner who signs in with a password.',
} as const;
export type SignOnFault = keyof typeof SIGN_ON_FAULTS;
/** What anybody signing in may be told. The rest is for whoever set it up, and is in the audit trail. */
export const OPEN_FAULTS: readonly SignOnFault[] = [
  'old',
  'off',
  'provider',
  'unreachable',
  'domain',
  'compares',
  'suspended',
  'invited',
];
/** What a page is told in its address when a sign-in did not work for a reason only the audit trail gives. */
export const NOT_SAID = 'refused';
