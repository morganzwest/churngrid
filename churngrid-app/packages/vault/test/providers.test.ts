import { generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, verify } from 'node:crypto';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AwsKms,
  AzureKeyVault,
  azureToken,
  GoogleKms,
  googleToken,
  type KeyProvider,
  LocalKey,
  type Send,
  VaultTransit,
} from '../src/index.ts';
import { signAws } from '../src/sign-aws.ts';

const token = async () => 'made-up-token';
const json = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });
const ARN = 'arn:aws:kms:eu-west-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab';
const GOOGLE_KEY = 'projects/made-up/locations/europe-west2/keyRings/churngrid/cryptoKeys/data';
const AZURE_KEY = 'https://made-up.vault.azure.net/keys/data';

/** Stand-ins that keep to the published request shapes. A local key does the wrapping behind them. */
const behind = new LocalKey(randomBytes(32));
const text = (b64: string) => Buffer.from(b64, 'base64').toString();
const aws: Send = async ({ headers, body }) => {
  const r = JSON.parse(body);
  expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=MADEUP\/\d{8}\/eu-west-2\/kms\/aws4_request, /);
  if (headers['x-amz-target'] === 'TrentService.Encrypt')
    return json({
      CiphertextBlob: Buffer.from(
        await behind.wrap(Buffer.from(r.Plaintext, 'base64'), r.EncryptionContext.context),
      ).toString('base64'),
    });
  return behind.unwrap(Buffer.from(r.CiphertextBlob, 'base64'), r.EncryptionContext.context).then(
    (k) => json({ Plaintext: Buffer.from(k).toString('base64') }),
    () => ({ status: 400, body: '{"__type":"InvalidCiphertextException","message":"secret detail"}' }),
  );
};
const google: Send = async ({ url, body }) => {
  const r = JSON.parse(body);
  const context = text(r.additionalAuthenticatedData);
  if (url === `https://cloudkms.googleapis.com/v1/${GOOGLE_KEY}:encrypt`)
    return json({
      ciphertext: Buffer.from(await behind.wrap(Buffer.from(r.plaintext, 'base64'), context)).toString('base64'),
    });
  expect(url).toBe(`https://cloudkms.googleapis.com/v1/${GOOGLE_KEY}:decrypt`);
  return behind.unwrap(Buffer.from(r.ciphertext, 'base64'), context).then(
    (k) => json({ plaintext: Buffer.from(k).toString('base64') }),
    () => ({ status: 400, body: '{}' }),
  );
};
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const azureCalls: string[] = [];
const azure: Send = async ({ url, body }) => {
  azureCalls.push(url);
  const { alg, value } = JSON.parse(body);
  expect(alg).toBe('RSA-OAEP-256');
  const input = Buffer.from(value, 'base64url');
  const kid = `${AZURE_KEY}/0123456789abcdef0123456789abcdef`;
  if (url === `${AZURE_KEY}/wrapkey?api-version=7.4`)
    return json({ kid, value: publicEncrypt({ key: rsa.publicKey, oaepHash: 'sha256' }, input).toString('base64url') });
  expect(url).toBe(`${kid}/unwrapkey?api-version=7.4`);
  try {
    return json({
      kid,
      value: privateDecrypt({ key: rsa.privateKey, oaepHash: 'sha256' }, input).toString('base64url'),
    });
  } catch {
    return { status: 400, body: '{}' };
  }
};

let server: StartedTestContainer;
let address = '';
const root = 'made-up-root-token';
const real: Send = async (r) => {
  const answer = await globalThis.fetch(r.url, r);
  return { status: answer.status, body: await answer.text() };
};
beforeAll(async () => {
  server = await new GenericContainer('hashicorp/vault:1.21')
    .withEnvironment({ VAULT_DEV_ROOT_TOKEN_ID: root, VAULT_DEV_LISTEN_ADDRESS: '0.0.0.0:8200' })
    .withAddedCapabilities('IPC_LOCK')
    .withExposedPorts(8200)
    .withWaitStrategy(Wait.forHttp('/v1/sys/health', 8200))
    .start();
  address = `http://${server.getHost()}:${server.getMappedPort(8200)}`;
  const admin = (path: string, body: object) =>
    globalThis.fetch(`${address}/v1/${path}`, {
      method: 'POST',
      headers: { 'x-vault-token': root },
      body: JSON.stringify(body),
    });
  expect((await admin('sys/mounts/transit', { type: 'transit' })).status).toBe(204);
  expect((await admin('transit/keys/churngrid', { type: 'aes256-gcm96' })).ok).toBe(true);
});
afterAll(() => server?.stop());

const providers: [string, () => KeyProvider][] = [
  ['a local key', () => new LocalKey(randomBytes(32))],
  [
    'AWS KMS (stand-in)',
    () =>
      new AwsKms({
        keyArn: ARN,
        credentials: async () => ({ accessKeyId: 'MADEUP', secretAccessKey: 'made-up' }),
        send: aws,
      }),
  ],
  ['Google Cloud KMS (stand-in)', () => new GoogleKms({ key: GOOGLE_KEY, token, send: google })],
  ['Azure Key Vault (stand-in)', () => new AzureKeyVault({ key: AZURE_KEY, token, send: azure })],
  [
    'Vault Transit (a real server)',
    () => new VaultTransit({ address, key: 'churngrid', token: async () => root, send: real }),
  ],
];
describe.each(providers)('%s', (_, make) => {
  it('gives back what it wrapped, and only for the same organisation', async () => {
    const provider = make();
    const key = randomBytes(32);
    const wrapped = await provider.wrap(key, 'org one');
    expect(Buffer.from(wrapped).includes(key)).toBe(false);
    expect(Buffer.from(await provider.unwrap(wrapped, 'org one'))).toEqual(key);
    await expect(provider.unwrap(wrapped, 'org two')).rejects.toThrow();
  });
  it('refuses what was altered', async () => {
    const provider = make();
    const wrapped = Buffer.from(await provider.wrap(randomBytes(32), 'org one'));
    const at = wrapped.length - 5;
    wrapped[at] = wrapped[at] === 65 ? 66 : 65;
    await expect(provider.unwrap(wrapped, 'org one')).rejects.toThrow();
  });
  it('has a name that holds no secret', () => {
    expect(make().name).toMatch(/^[a-z-]+:/);
    expect(make().name).not.toMatch(/made-up-(root-)?token/);
  });
});

describe('provider failures', () => {
  it('repeat nothing that came back', async () => {
    const provider = new AwsKms({
      keyArn: ARN,
      credentials: async () => ({ accessKeyId: 'MADEUP', secretAccessKey: 'made-up' }),
      send: aws,
    });
    await expect(provider.unwrap(randomBytes(80), 'x')).rejects.toThrow(/^aws-kms: answered 400$/);
  });
  it.each([
    ['nothing', ''],
    ['a page', '<html>'],
    ['the wrong JSON', '{"other":1}'],
    ['an empty key', '{"plaintext":""}'],
  ])('include %s as an answer', async (_, body) => {
    const provider = new GoogleKms({ key: GOOGLE_KEY, token, send: async () => ({ status: 200, body }) });
    await expect(provider.unwrap(randomBytes(40), 'x')).rejects.toThrow('without a key');
  });
  it('never call an Azure address that came out of the database', async () => {
    const provider = new AzureKeyVault({ key: AZURE_KEY, token, send: azure });
    azureCalls.length = 0;
    for (const kid of [
      'https://elsewhere.example/keys/data/0a',
      `${AZURE_KEY}-other/0a`,
      `${AZURE_KEY}/../../secrets/x`,
      `${AZURE_KEY}/`,
    ])
      await expect(provider.unwrap(Buffer.from(`${kid} AAAA`), 'x')).rejects.toThrow('did not wrap');
    expect(azureCalls).toEqual([]);
  });
  it('refuse a weak or badly named key at the start', () => {
    expect(() => new LocalKey(new Uint8Array(32))).toThrow('not random');
    expect(() => new LocalKey(randomBytes(16))).toThrow('32 bytes');
    const credentials = async () => ({ accessKeyId: 'a', secretAccessKey: 'b' });
    expect(() => new AwsKms({ keyArn: 'alias/churngrid', credentials, send: aws })).toThrow('full ARN');
    expect(() => new GoogleKms({ key: 'data', token, send: google })).toThrow('resource name');
    expect(() => new AzureKeyVault({ key: 'https://elsewhere.example/keys/a', token, send: azure })).toThrow('address');
    expect(() => new VaultTransit({ address, key: '../sys', token, send: real })).toThrow('plain names');
  });
});

describe('signing in to a provider', () => {
  it('AWS: gives the published example its published signature', async () => {
    // "get-vanilla" from AWS's own test suite for version 4 signatures
    const headers = await signAws({
      method: 'GET',
      url: new URL('https://example.amazonaws.com/'),
      region: 'us-east-1',
      service: 'service',
      credentials: {
        accessKeyId: 'AKIDEXAMPLE',
        secretAccessKey: ['wJalrXUtnFEMI', 'K7MDENG+bPxRfiCYEXAMPLEKEY'].join('/'),
      },
      headers: {},
      body: '',
      at: new Date('2015-08-30T12:36:00Z'),
      applyChecksum: false,
    });
    expect(headers.authorization).toContain('5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });
  it('Google: signs a request that its public key accepts, and asks once for many callers', async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const private_key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    let asked = 0;
    let clock = Date.parse('2026-12-26T09:00:00Z');
    const get = googleToken(
      { client_email: 'churngrid@made-up.example', private_key },
      async ({ body }) => {
        asked++;
        const [head = '', claims = '', signature = ''] = (new URLSearchParams(body).get('assertion') ?? '').split('.');
        const good = verify(
          'RSA-SHA256',
          Buffer.from(`${head}.${claims}`),
          pair.publicKey,
          Buffer.from(signature, 'base64url'),
        );
        expect(good).toBe(true);
        return json({ access_token: `token ${asked}`, expires_in: 3600 });
      },
      () => clock,
    );
    expect(await Promise.all([get(), get(), get()])).toEqual(['token 1', 'token 1', 'token 1']);
    clock += 58 * 60_000;
    expect(await get()).toBe('token 1');
    clock += 2 * 60_000;
    expect(await get()).toBe('token 2');
  });
  it('Azure: a failure is not remembered', async () => {
    let tries = 0;
    const get = azureToken({ tenantId: 'made-up', clientId: 'a', clientSecret: 'very-secret' }, async () =>
      ++tries === 1 ? { status: 503, body: 'very-secret' } : json({ access_token: 'ok', expires_in: 3600 }),
    );
    await expect(get()).rejects.toThrow(/^azure-key-vault: signing in answered 503$/);
    expect(await get()).toBe('ok');
  });
});
