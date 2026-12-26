import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto';
import { JobClaims, PassageClaims } from '@churngrid/contract';

/**
 * Short-lived passes between ChurnGrid's own services. Only the app can sign one. The engine, the reader and the
 * outbound guard hold just the public half, so taking one of them over does not let anybody make a pass.
 * `python/service` checks the same tokens.
 */
export type Claims = JobClaims | PassageClaims;
const LONGEST = 24 * 60 * 60;
const PREFIX = 'cg1';
const signed = (payload: string) => Buffer.from(`churngrid/token/v1\0${payload}`);

export class TokenRefused extends Error {
  override readonly name = 'TokenRefused';
  constructor() {
    super('This token was not accepted');
  }
}

export function makeTokenKeys(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

export class TokenMaker {
  readonly #key: KeyObject;
  readonly #now: () => number;
  constructor(privateKey: string, now = Date.now) {
    this.#key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), type: 'pkcs8', format: 'der' });
    if (this.#key.asymmetricKeyType !== 'ed25519') throw new Error('The token key must be Ed25519');
    this.#now = now;
  }
  #make(claims: Claims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${PREFIX}.${payload}.${sign(null, signed(payload), this.#key).toString('base64url')}`;
  }
  #until(seconds: number): number {
    if (!(seconds > 0 && seconds <= LONGEST)) throw new Error('A token lasts for a day at most');
    return Math.floor(this.#now() / 1000) + seconds;
  }
  job(claims: Omit<JobClaims, 'expires'>, seconds: number): string {
    return this.#make(JobClaims.parse({ ...claims, expires: this.#until(seconds) }));
  }
  passage(claims: Omit<PassageClaims, 'expires' | 'for'>, seconds: number): string {
    return this.#make(PassageClaims.parse({ ...claims, for: 'guard', expires: this.#until(seconds) }));
  }
}

export class TokenChecker {
  readonly #key: KeyObject;
  readonly #now: () => number;
  constructor(publicKey: string, now = Date.now) {
    this.#key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), type: 'spki', format: 'der' });
    if (this.#key.asymmetricKeyType !== 'ed25519') throw new Error('The token key must be Ed25519');
    this.#now = now;
  }
  #open(token: string): unknown {
    const [prefix, payload, signature, ...more] = token.length > 4000 ? [] : token.split('.');
    if (prefix !== PREFIX || !payload || !signature || more.length > 0) throw new TokenRefused();
    if (!verify(null, signed(payload), this.#key, Buffer.from(signature, 'base64url'))) throw new TokenRefused();
    return JSON.parse(Buffer.from(payload, 'base64url').toString());
  }
  passage(token: string): PassageClaims {
    const claims = PassageClaims.safeParse(this.#open(token));
    if (!claims.success || claims.data.expires * 1000 <= this.#now()) throw new TokenRefused();
    return claims.data;
  }
}
