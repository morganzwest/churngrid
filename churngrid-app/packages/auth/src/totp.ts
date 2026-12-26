import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SECONDS = 30;

export function base32(bytes: Uint8Array): string {
  let text = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(value >>> bits) & 31];
    }
  }
  return bits ? text + ALPHABET[(value << (5 - bits)) & 31] : text;
}
export function fromBase32(text: string): Buffer {
  const bytes: number[] = [];
  let value = 0;
  let bits = 0;
  for (const letter of text) {
    const at = ALPHABET.indexOf(letter);
    if (at < 0) throw new Error('Not base32');
    value = ((value << 5) | at) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  return Buffer.from(bytes);
}

/** 160 random bits, as RFC 4226 asks. */
export const newKey = () => base32(randomBytes(20));
export const stepAt = (now: Date) => Math.floor(now.getTime() / 1000 / SECONDS);

/** RFC 6238 with SHA-1 and six digits, which is what every authenticator app understands. */
export function codeAt(key: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', fromBase32(key)).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step a code belongs to, now or one step either way for a clock that is a little wrong. */
export function stepOf(key: string, code: string, now: Date): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  let found: number | undefined;
  // Every step is worked out whichever one fits, so the time says nothing
  for (const step of [-1, 0, 1].map((d) => stepAt(now) + d))
    if (timingSafeEqual(Buffer.from(codeAt(key, step)), Buffer.from(code))) found = step;
  return found;
}

/** What the QR code holds. */
export const setUpLink = (key: string, email: string) =>
  `otpauth://totp/ChurnGrid:${encodeURIComponent(email)}?secret=${key}&issuer=ChurnGrid&algorithm=SHA1&digits=6&period=${SECONDS}`;

/** Eighty random bits, so that a fingerprint of one cannot be turned back by trying. */
export const newRecoveryCode = () => (base32(randomBytes(10)).toLowerCase().match(/.{4}/g) ?? []).join('-');
/** However a person types it: capitals, spaces, no dashes. */
export const plainRecoveryCode = (text: string) => text.toLowerCase().replace(/[^a-z2-7]/g, '');
