import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type AwsCredentials, signAws } from './sign-aws.ts';

/** Wraps and unwraps an organisation's data key. The installation's own key never leaves the provider. */
export interface KeyProvider {
  /** Names the provider and its key, such as `aws-kms:arn:…`. Saved beside each wrapped key, and holds no secret. */
  readonly name: string;
  /** `context` ties a wrapped key to its organisation, so that it cannot be moved to another. */
  wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array>;
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array>;
}

/** Sends one request. The outbound guard supplies it, because this package may not connect to anything itself. */
export type Send = (request: {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<{ status: number; body: string }>;

/** Says which provider failed and with what status. Never what was sent or what came back. */
export class KeyProviderError extends Error {
  override readonly name = 'KeyProviderError';
  constructor(provider: string, what: string) {
    super(`${provider}: ${what}`);
  }
}

/** AES-256-GCM as nonce, tag, contents. For data keys only, which are few and never repeat. */
function lock(key: Uint8Array, plain: Uint8Array, context: string): Uint8Array {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

/** For self-hosting: 32 random bytes that the installation keeps in a file outside the database and its backups. */
export class LocalKey implements KeyProvider {
  readonly name: string;
  readonly #key: Uint8Array;
  constructor(key: Uint8Array) {
    if (key.length !== 32) throw new KeyProviderError('local', 'the key must be 32 bytes');
    if (new Set(key).size < 8) throw new KeyProviderError('local', 'the key is not random');
    this.#key = Uint8Array.from(key);
    this.name = `local:${createHash('sha256').update('churngrid/key-name\0').update(key).digest('hex').slice(0, 16)}`;
  }
  async wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array> {
    return lock(this.#key, dataKey, context);
  }
  async unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    try {
      const open = createDecipheriv('aes-256-gcm', this.#key, wrapped.subarray(0, 12), { authTagLength: 16 });
      open.setAAD(Buffer.from(context)).setAuthTag(wrapped.subarray(12, 28));
      return Buffer.concat([open.update(wrapped.subarray(28)), open.final()]);
    } catch {
      throw new KeyProviderError('local', 'this key did not wrap it, or it was altered');
    }
  }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const contextHash = (context: string) => createHash('sha256').update(context).digest();

/** Asks a provider and gives back its JSON, or an error that repeats nothing from either side. */
async function ask(
  provider: string,
  send: Send,
  url: string,
  headers: Record<string, string>,
  body: string,
  field: (json: Record<string, unknown>) => unknown,
): Promise<string> {
  const answer = await send({ method: 'POST', url, headers, body }).catch(() => {
    throw new KeyProviderError(provider, 'could not be reached');
  });
  if (answer.status !== 200) throw new KeyProviderError(provider, `answered ${answer.status}`);
  let found: unknown;
  try {
    found = field(JSON.parse(answer.body));
  } catch {}
  if (typeof found !== 'string' || found === '') throw new KeyProviderError(provider, 'gave an answer without a key');
  return found;
}
const jsonHeaders = (token: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${token}` });

export class AwsKms implements KeyProvider {
  readonly name: string;
  readonly #o: { keyArn: string; credentials: () => Promise<AwsCredentials>; send: Send; endpoint?: string };
  readonly #region: string;
  constructor(options: { keyArn: string; credentials: () => Promise<AwsCredentials>; send: Send; endpoint?: string }) {
    const region = options.keyArn.match(/^arn:aws[\w-]*:kms:([a-z0-9-]+):\d{12}:key\/[\w-]+$/)?.[1];
    if (!region) throw new KeyProviderError('aws-kms', 'the key must be given as a full ARN');
    this.#o = options;
    this.#region = region;
    this.name = `aws-kms:${options.keyArn}`;
  }
  async #call(action: 'Encrypt' | 'Decrypt', body: object, field: string): Promise<Uint8Array> {
    const url = new URL(this.#o.endpoint ?? `https://kms.${this.#region}.amazonaws.com/`);
    const text = JSON.stringify({ KeyId: this.#o.keyArn, ...body });
    const headers = await signAws({
      url,
      region: this.#region,
      service: 'kms',
      credentials: await this.#o.credentials(),
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `TrentService.${action}` },
      body: text,
    });
    return Buffer.from(await ask('aws-kms', this.#o.send, url.href, headers, text, (j) => j[field]), 'base64');
  }
  wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array> {
    return this.#call('Encrypt', { Plaintext: b64(dataKey), EncryptionContext: { context } }, 'CiphertextBlob');
  }
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    return this.#call('Decrypt', { CiphertextBlob: b64(wrapped), EncryptionContext: { context } }, 'Plaintext');
  }
}

export class GoogleKms implements KeyProvider {
  readonly name: string;
  readonly #o: { key: string; token: () => Promise<string>; send: Send };
  constructor(options: { key: string; token: () => Promise<string>; send: Send }) {
    if (!/^projects\/[\w.:-]+\/locations\/[\w-]+\/keyRings\/[\w-]+\/cryptoKeys\/[\w-]+$/.test(options.key))
      throw new KeyProviderError('google-kms', 'the key must be a full resource name');
    this.#o = options;
    this.name = `google-kms:${options.key}`;
  }
  async #call(action: 'encrypt' | 'decrypt', body: object, field: string): Promise<Uint8Array> {
    const url = `https://cloudkms.googleapis.com/v1/${this.#o.key}:${action}`;
    const headers = jsonHeaders(await this.#o.token());
    return Buffer.from(
      await ask('google-kms', this.#o.send, url, headers, JSON.stringify(body), (j) => j[field]),
      'base64',
    );
  }
  wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array> {
    const additionalAuthenticatedData = b64(Buffer.from(context));
    return this.#call('encrypt', { plaintext: b64(dataKey), additionalAuthenticatedData }, 'ciphertext');
  }
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    const additionalAuthenticatedData = b64(Buffer.from(context));
    return this.#call('decrypt', { ciphertext: b64(wrapped), additionalAuthenticatedData }, 'plaintext');
  }
}

/**
 * Azure's RSA keys take no context, so its fingerprint is wrapped together with the data key and compared afterwards.
 * Anyone can wrap with a public key. That is why only the application's own role may write `org_keys`.
 */
export class AzureKeyVault implements KeyProvider {
  readonly name: string;
  readonly #o: { key: string; token: () => Promise<string>; send: Send };
  constructor(options: { key: string; token: () => Promise<string>; send: Send }) {
    if (!/^https:\/\/[a-z0-9-]+\.vault\.azure\.net\/keys\/[\w-]+$/i.test(options.key))
      throw new KeyProviderError(
        'azure-key-vault',
        'the key must be an address like https://name.vault.azure.net/keys/name',
      );
    this.#o = options;
    this.name = `azure-key-vault:${options.key}`;
  }
  async #call(address: string, action: 'wrapkey' | 'unwrapkey', value: string, field: 'kid' | 'value' | 'both') {
    const body = JSON.stringify({ alg: 'RSA-OAEP-256', value });
    const url = `${address}/${action}?api-version=7.4`;
    return ask('azure-key-vault', this.#o.send, url, jsonHeaders(await this.#o.token()), body, (j) =>
      field === 'both' ? typeof j.kid === 'string' && typeof j.value === 'string' && `${j.kid} ${j.value}` : j[field],
    );
  }
  async wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array> {
    const both = Buffer.concat([contextHash(context), dataKey]).toString('base64url');
    // Azure needs the exact version to unwrap, so its address is kept with the result
    return Buffer.from(await this.#call(this.#o.key, 'wrapkey', both, 'both'));
  }
  async unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    const [kid = '', value = ''] = Buffer.from(wrapped).toString().split(' ');
    // Never call an address that came out of the database unless it is a version of our own key
    if (
      !kid.toLowerCase().startsWith(`${this.#o.key.toLowerCase()}/`) ||
      !/^[0-9a-f]+$/i.test(kid.slice(this.#o.key.length + 1))
    )
      throw new KeyProviderError('azure-key-vault', 'this key did not wrap it');
    const both = Buffer.from(await this.#call(kid, 'unwrapkey', value, 'value'), 'base64url');
    if (both.length !== 64 || !timingSafeEqual(both.subarray(0, 32), contextHash(context)))
      throw new KeyProviderError('azure-key-vault', 'this belongs to another organisation');
    return both.subarray(32);
  }
}

export class VaultTransit implements KeyProvider {
  readonly name: string;
  readonly #o: { address: string; mount: string; key: string; token: () => Promise<string>; send: Send };
  constructor(options: { address: string; mount?: string; key: string; token: () => Promise<string>; send: Send }) {
    const mount = options.mount ?? 'transit';
    if (!/^[\w-]+$/.test(mount) || !/^[\w-]+$/.test(options.key))
      throw new KeyProviderError('vault-transit', 'the mount and key are plain names');
    this.#o = { ...options, mount, address: options.address.replace(/\/+$/, '') };
    this.name = `vault-transit:${this.#o.address}/${mount}/${options.key}`;
  }
  async #call(action: 'encrypt' | 'decrypt', body: object, field: string): Promise<string> {
    const url = `${this.#o.address}/v1/${this.#o.mount}/${action}/${this.#o.key}`;
    const headers = { 'content-type': 'application/json', 'x-vault-token': await this.#o.token() };
    return ask(
      'vault-transit',
      this.#o.send,
      url,
      headers,
      JSON.stringify(body),
      (j) => (j.data as Record<string, unknown>)[field],
    );
  }
  async wrap(dataKey: Uint8Array, context: string): Promise<Uint8Array> {
    const associated_data = b64(Buffer.from(context));
    return Buffer.from(await this.#call('encrypt', { plaintext: b64(dataKey), associated_data }, 'ciphertext'));
  }
  async unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    const associated_data = b64(Buffer.from(context));
    const ciphertext = Buffer.from(wrapped).toString();
    return Buffer.from(await this.#call('decrypt', { ciphertext, associated_data }, 'plaintext'), 'base64');
  }
}
