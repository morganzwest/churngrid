import { createHash, randomBytes } from 'node:crypto';

/** 256 random bits, for a session or a link. Only `fingerprint` of it is ever saved (SEC-11). */
export const newSecret = () => randomBytes(32).toString('base64url');
export const fingerprint = (text: string) => createHash('sha256').update(text).digest();

export const normalEmail = (email: string) => email.trim().normalize('NFKC').toLowerCase();
/** Good enough to catch a slip. The link that is sent is what proves the address. */
export const looksLikeEmail = (email: string) =>
  email.length <= 254 && /^[^\s@<>"(),:;[\]\\]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.)+[\p{L}\p{N}-]{2,63}$/u.test(email);

/** "Firefox on Windows", so that a person can recognise a session. Nothing depends on it being right. */
export function deviceName(agent: string | undefined): string {
  const first = (names: [RegExp, string][]) => names.find(([sign]) => sign.test(agent ?? ''))?.[1];
  const browser = first([
    [/Edg\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Firefox\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ]);
  const system = first([
    [/iPhone|iPad/, 'iOS'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/Mac OS X/, 'macOS'],
    [/Linux/, 'Linux'],
  ]);
  return `${browser ?? 'Unknown browser'}${system ? ` on ${system}` : ''}`;
}
