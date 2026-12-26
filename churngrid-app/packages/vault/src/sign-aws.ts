import { createHash, createHmac } from 'node:crypto';
import { SignatureV4 } from '@smithy/signature-v4';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

type Input = string | ArrayBuffer | ArrayBufferView;
const bytes = (d: Input) =>
  typeof d === 'string'
    ? d
    : d instanceof ArrayBuffer
      ? new Uint8Array(d)
      : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);

/** The shape the signer asks for, over Node's own hash. */
class Sha256 {
  readonly #hash;
  constructor(secret?: Input) {
    this.#hash = secret === undefined ? createHash('sha256') : createHmac('sha256', bytes(secret));
  }
  update(data: Input): void {
    this.#hash.update(bytes(data));
  }
  async digest(): Promise<Uint8Array> {
    return this.#hash.digest();
  }
  reset(): void {
    throw new Error('Used once');
  }
}

/** Adds the headers that AWS asks for. Exported from the file and not from the package, so that a test can reach it. */
export async function signAws(r: {
  method?: 'GET' | 'POST';
  url: URL;
  region: string;
  service: string;
  credentials: AwsCredentials;
  headers: Record<string, string>;
  body: string;
  at?: Date;
  applyChecksum?: boolean;
}): Promise<Record<string, string>> {
  const signer = new SignatureV4({
    credentials: r.credentials,
    region: r.region,
    service: r.service,
    sha256: Sha256,
    applyChecksum: r.applyChecksum ?? true,
  });
  const signed = await signer.sign(
    {
      method: r.method ?? 'POST',
      protocol: r.url.protocol,
      hostname: r.url.hostname,
      path: r.url.pathname,
      headers: { ...r.headers, host: r.url.host },
      body: r.body,
    },
    r.at ? { signingDate: r.at } : {},
  );
  return signed.headers;
}
