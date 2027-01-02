import { createHash, randomBytes } from 'node:crypto';
import { domainToASCII, domainToUnicode } from 'node:url';

/** 256 random bits, for a session or a link. Only `fingerprint` of it is ever saved (SEC-11). */
export const newSecret = () => randomBytes(32).toString('base64url');
export const fingerprint = (text: string) => createHash('sha256').update(text).digest();

/** In small letters, and the domain as the DNS writes it, so that one address has one spelling. */
export function normalEmail(email: string): string {
  const typed = email.trim().normalize('NFKC').toLowerCase();
  const at = typed.lastIndexOf('@');
  const domain = typed.slice(at + 1);
  // It reads its text as part of a web address, and would drop what follows a slash
  const known = /^[\p{L}\p{M}\p{N}.-]+$/u.test(domain) ? domainToASCII(domain) : '';
  return typed.slice(0, at + 1) + (known || domain);
}
export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1);
/**
 * Whether a provider or a directory wrote it as it is kept here. An address with other letters that only look the same may belong to
 * somebody else there. A domain may still be written in its own script.
 */
export function isWritten(email: string, given: string): boolean {
  const plain = given.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const domain = domainOf(email);
  return plain === email || plain === `${email.slice(0, -domain.length)}${domainToUnicode(domain)}`;
}
/**
 * Signs that nobody sees: control and format characters, those without a meaning, the joiners, blank letters, signs that
 * only choose how the one before them looks, and the empty Braille pattern. An address is what people can read and type.
 */
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** Good enough to catch a slip. The link that is sent is what proves the address. */
export const looksLikeEmail = (email: string) =>
  email.length <= 254 &&
  !UNSEEN.test(email) &&
  /^[^\s@<>"(),:;[\]\\]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.)+[\p{L}\p{N}-]{2,63}$/u.test(email);

/** "Firefox on Windows", so that a person can recognise a session. One whose name changes has ended (T-13). */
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
