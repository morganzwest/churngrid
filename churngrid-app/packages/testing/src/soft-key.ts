import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
const url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
/** Just enough CBOR for a passkey: whole numbers, bytes, text and maps. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  const head = (kind: number, n: number) =>
    n < 24
      ? Buffer.from([(kind << 5) | n])
      : n < 256
        ? Buffer.from([(kind << 5) | 24, n])
        : Buffer.from([(kind << 5) | 25, n >> 8, n & 255]);
  if (typeof value === 'number') return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  const pairs = [...value].flatMap(([k, v]) => [cbor(k), cbor(v as number)]);
  return Buffer.concat([head(5, value.size), ...pairs]);
}

export interface SoftKeyFaults {
  origin?: string;
  host?: string;
  /** False when nobody's fingerprint, face or PIN was checked. */
  verified?: boolean;
  counter?: number;
}
/** A passkey made of software, which can also misbehave as a real one never would. */
export class SoftKey {
  readonly id = randomBytes(32);
  readonly #pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly #origin: string;
  counter = 0;
  constructor(origin: string) {
    this.#origin = origin;
  }

  #data(faults: SoftKeyFaults, extra = Buffer.alloc(0)) {
    const { host = new URL(this.#origin).hostname, verified = true, counter = ++this.counter } = faults;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const flags = 0x01 | (verified ? 0x04 : 0) | (extra.length ? 0x40 : 0);
    return Buffer.concat([sha(host), Buffer.from([flags]), count, extra]);
  }
  #client(type: string, challenge: string, faults: SoftKeyFaults) {
    const { origin = this.#origin } = faults;
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  register(options: { challenge: string }, faults: SoftKeyFaults = {}) {
    const { x = '', y = '' } = this.#pair.publicKey.export({ format: 'jwk' });
    const key = new Map<number, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x, 'base64url')],
      [-3, Buffer.from(y, 'base64url')],
    ]);
    const length = Buffer.from([0, this.id.length]);
    const data = this.#data(faults, Buffer.concat([Buffer.alloc(16), length, this.id, cbor(key)]));
    const attestation = new Map<string, unknown>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', data],
    ]);
    return {
      ...this.#outside(),
      response: {
        clientDataJSON: url(this.#client('webauthn.create', options.challenge, faults)),
        attestationObject: url(cbor(attestation)),
        transports: ['internal' as const],
      },
    };
  }

  answer(options: { challenge: string }, faults: SoftKeyFaults = {}) {
    const data = this.#data(faults);
    const client = this.#client('webauthn.get', options.challenge, faults);
    return {
      ...this.#outside(),
      response: {
        clientDataJSON: url(client),
        authenticatorData: url(data),
        signature: url(sign('sha256', Buffer.concat([data, sha(client)]), this.#pair.privateKey)),
      },
    };
  }

  #outside() {
    return { id: url(this.id), rawId: url(this.id), type: 'public-key' as const, clientExtensionResults: {} };
  }
}
