import { type OidcFaults, StandInOidc } from '@churngrid/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { findIssuer, oidcAddress, readOidc } from '../src/oidc.ts';
import { SignOnRefused } from '../src/sign-on-types.ts';

const redirect = 'https://churngrid.example/api/sign-on/org_harbour/oidc';
const ours = { redirect, state: 'the-state', nonce: 'the-nonce', verifier: 'v'.repeat(43) };
let theirs: StandInOidc;
beforeEach(() => {
  theirs = new StandInOidc();
});
const provider = (p = theirs) => ({ issuer: p.issuer, clientId: p.clientId, secret: p.secret });
const asked = (more: object = {}) => ({
  ...ours,
  provider: provider(),
  send: (r: { url: string; body?: string }) => theirs.send(r),
  ...more,
});
const fault = <T>(work: Promise<T>) =>
  work.catch((e) => {
    if (e instanceof SignOnRefused) return e.fault;
    throw e;
  });
const back = async (email = 'robin@harbour.example') =>
  new URL(theirs.approve(await oidcAddress(asked(), false), email));
const signIn = async (faults: OidcFaults = {}, email?: string) => {
  const { search } = await back(email);
  theirs.faults = faults;
  return fault(readOidc(asked(), search));
};

describe('signing in', () => {
  it('sends a state, a nonce and PKCE, and reads who came back', async () => {
    const address = new URL(await oidcAddress(asked(), false));
    expect(Object.fromEntries(address.searchParams)).toMatchObject({
      response_type: 'code',
      redirect_uri: redirect,
      state: 'the-state',
      nonce: 'the-nonce',
      code_challenge_method: 'S256',
    });
    expect(address.searchParams.get('code_challenge')).not.toContain('vvv');
    expect(await signIn()).toMatchObject({ emails: ['robin@harbour.example'], name: 'Robin Hale' });
  });
  it('asks for a new sign-in when somebody has to prove that it is them', async () => {
    const { searchParams } = new URL(await oidcAddress(asked(), true));
    expect([searchParams.get('prompt'), searchParams.get('max_age')]).toEqual(['login', '0']);
  });
  it('asks for the email when the token has none', async () => {
    const claims = { email: undefined, email_verified: undefined };
    expect(await signIn({ claims, info: { email: 'info@harbour.example' } })).toMatchObject({
      emails: ['info@harbour.example'],
    });
    expect(await signIn({ claims, info: { sub: 'somebody-else', email: 'info@harbour.example' } })).toBe('token');
  });
  it('gives the secret in the way the provider takes it', async () => {
    const seen: string[] = [];
    theirs.faults = { document: { token_endpoint_auth_methods_supported: undefined } };
    const { search } = await back();
    const send = (r: { url: string; headers?: Record<string, string> }) => {
      if (r.url.endsWith('/token')) seen.push(r.headers?.authorization ?? '');
      return theirs.send(r);
    };
    await fault(readOidc(asked({ send }), search));
    expect(seen).toEqual([expect.stringMatching(/^Basic /)]);
  });
});

describe('an answer that is not right', () => {
  it('is refused with another state, or none', async () => {
    const good = await back();
    for (const state of ['another', '']) {
      const query = new URLSearchParams(good.search);
      if (state) query.set('state', state);
      else query.delete('state');
      expect(await fault(readOidc(asked(), `?${query}`))).toBe('token');
    }
  });
  it.each<[string, OidcFaults, string]>([
    ['the nonce of somebody else', { claims: { nonce: 'another' } }, 'token'],
    ['no nonce', { claims: { nonce: undefined } }, 'token'],
    ['a key that the provider does not publish', { strangeKey: true }, 'token'],
    ['no signature', { header: { alg: 'none' } }, 'token'],
    ['a shared key', { header: { alg: 'HS256' } }, 'token'],
    ['another service', { claims: { aud: 'somebody-else' } }, 'token'],
    ['another issuer', { claims: { iss: 'https://id.northgate.example' } }, 'token'],
    ['an end that has passed', { claims: { exp: Math.floor(Date.now() / 1000) - 600 } }, 'token'],
    ['an address that was not verified', { claims: { email_verified: false } }, 'unverified'],
  ])('is refused with %s', async (_, faults, why) => {
    expect(await signIn(faults)).toBe(why);
  });
  it('is refused without the PKCE verifier, for another redirect address, or used twice', async () => {
    expect(await fault(readOidc(asked({ verifier: 'x'.repeat(43) }), (await back()).search))).toBe('secret');
    const other = redirect.replace('harbour', 'northgate');
    expect(await fault(readOidc(asked({ redirect: other }), (await back()).search))).toBe('secret');
    const { search } = await back();
    await readOidc(asked(), search);
    expect(await fault(readOidc(asked(), search))).toBe('secret');
  });
  it('is refused when it names another issuer than the one that was asked', async () => {
    // How one provider would pass its code off as another's
    const mixed = `${(await back()).search}&iss=${encodeURIComponent('https://id.northgate.example')}`;
    expect(await fault(readOidc(asked(), mixed))).toBe('token');
  });
  it('is refused with what the provider said, without its words', async () => {
    expect(await fault(readOidc(asked(), '?error=access_denied&error_description=Call+me&state=the-state'))).toBe(
      'provider',
    );
    theirs.down = true;
    expect(await fault(readOidc(asked(), '?code=x&state=the-state'))).toBe('unreachable');
  });
});

describe('a provider', () => {
  const look = (p = theirs) => fault(findIssuer(provider(p), (r) => p.send(r)));
  it('is found by its issuer, and keeps its own spelling', async () => {
    expect(await look()).toBe('https://id.harbour.example');
    expect(
      await fault(findIssuer({ ...provider(), issuer: 'https://id.harbour.example/' }, (r) => theirs.send(r))),
    ).toBe('https://id.harbour.example');
    theirs.down = true;
    expect(await look()).toBe('unreachable');
  });
  it('is refused when it is another one, or serves many organisations at once', async () => {
    theirs.faults = { document: { issuer: 'https://id.northgate.example' } };
    expect(['issuer', 'token']).toContain(await look());
    const entra = new StandInOidc('https://login.microsoftonline.com/common/v2.0');
    entra.faults = { document: { issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' } };
    expect(['issuer', 'token']).toContain(await look(entra));
    expect(
      await look(new StandInOidc('https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0')),
    ).toBe('issuer');
  });
  it('is refused with an address that is not HTTPS', async () => {
    for (const name of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      theirs.faults = { document: { [name]: 'http://id.harbour.example/plain' } };
      expect(await look(), name).toBe('shape');
    }
  });
  it('at Google has to vouch for the domain, not only for the address', async () => {
    theirs = new StandInOidc('https://accounts.google.com');
    expect(await signIn()).toBe('domain');
    // The company may have several domains, so whether this one is proved is asked where they are known
    expect(await signIn({ claims: { hd: 'Primary.example' } })).toMatchObject({
      emails: ['robin@harbour.example'],
      company: 'primary.example',
    });
  });
});
