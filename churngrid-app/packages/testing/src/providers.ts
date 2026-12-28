import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { generate } from 'selfsigned';
import { SignedXml } from 'xml-crypto';

/*
 * Stand-ins for companies' identity providers. They speak the real protocols with keys of their own, and can also
 * misbehave as a real one never would. Nothing here has met a real provider.
 */

const C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const plain = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

export interface SamlSaid {
  /** The ID of the request, our entity ID and our reply address. */
  request: string;
  entity: string;
  acs: string;
  email: string;
  name?: string;
}
export interface SamlFaults {
  issuer?: string;
  audience?: string;
  recipient?: string;
  about?: string;
  /** Minutes from now. */
  from?: number;
  until?: number;
  signedIn?: number;
  sessionUntil?: number;
  signs?: ('assertion' | 'response')[];
  algorithm?: string;
  digest?: string;
  transforms?: string[];
  status?: string;
  attributes?: string;
  /** Changes the finished text before it is signed, or after. */
  before?: (xml: string) => string;
  after?: (xml: string) => string;
}
export class StandInSaml {
  readonly issuer: string;
  readonly entry: string;
  readonly certificate: string;
  readonly #key: string;
  private constructor(host: string, pair: { cert: string; private: string }) {
    this.issuer = `https://${host}/metadata`;
    this.entry = `https://${host}/saml`;
    this.certificate = pair.cert;
    this.#key = pair.private;
  }
  static async make(host = 'id.harbour.example'): Promise<StandInSaml> {
    return new StandInSaml(host, await generate([{ name: 'commonName', value: host }], { keySize: 2048 }));
  }

  metadata(entry = this.entry): string {
    const certificate = this.certificate.replace(/-----[^-]+-----|\s/g, '');
    return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${this.issuer}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data>
      <ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${entry}/post"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${entry}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
  }

  /** What a request asks for, read from the address that somebody was sent to. */
  static read(address: string): Omit<SamlSaid, 'email'> & { again: boolean } {
    const xml = inflateRawSync(
      Buffer.from(new URL(address).searchParams.get('SAMLRequest') ?? '', 'base64'),
    ).toString();
    const find = (pattern: RegExp) => xml.match(pattern)?.[1] ?? '';
    return {
      request: find(/ ID="([^"]+)"/),
      entity: find(/<saml:Issuer[^>]*>([^<]+)</),
      acs: find(/AssertionConsumerServiceURL="([^"]+)"/),
      again: xml.includes('ForceAuthn="true"'),
    };
  }

  /** A signed answer, as the browser would post it. */
  answer(said: SamlSaid, faults: SamlFaults = {}): string {
    const { signs = ['assertion'], from = -1, until = 5, about = said.request, recipient = said.acs } = faults;
    const issuer = `<saml:Issuer>${faults.issuer ?? this.issuer}</saml:Issuer>`;
    const attribute = (name: string, value: string) =>
      `<saml:Attribute Name="${name}"><saml:AttributeValue>${plain(value)}</saml:AttributeValue></saml:Attribute>`;
    const session = faults.sessionUntil ? ` SessionNotOnOrAfter="${at(faults.sessionUntil)}"` : '';
    const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assertion${randomBytes(8).toString('hex')}" Version="2.0" IssueInstant="${at(0)}">${issuer}<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${plain(said.email)}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${at(until)}" Recipient="${recipient}" InResponseTo="${about}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${at(from)}" NotOnOrAfter="${at(until)}"><saml:AudienceRestriction><saml:Audience>${faults.audience ?? said.entity}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${at(faults.signedIn ?? 0)}"${session}><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement>${faults.attributes ?? attribute('email', said.email) + attribute('displayName', said.name ?? 'Robin Hale')}</saml:AttributeStatement></saml:Assertion>`;
    let xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_response${randomBytes(8).toString('hex')}" Version="2.0" IssueInstant="${at(0)}" Destination="${said.acs}" InResponseTo="${about}">${issuer}<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:${faults.status ?? 'Success'}"/></samlp:Status>${assertion}</samlp:Response>`;
    if (faults.before) xml = faults.before(xml);
    // The inner one first, because the outer one covers it
    for (const part of ['assertion', 'response'] as const) if (signs.includes(part)) xml = this.sign(xml, part, faults);
    if (faults.after) xml = faults.after(xml);
    return Buffer.from(xml).toString('base64');
  }

  sign(xml: string, part: 'assertion' | 'response', faults: SamlFaults = {}): string {
    const element = `//*[local-name(.)='${part === 'assertion' ? 'Assertion' : 'Response'}']`;
    const signed = new SignedXml({
      privateKey: this.#key,
      signatureAlgorithm: faults.algorithm ?? 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm: C14N,
    });
    signed.addReference({
      xpath: element,
      transforms: faults.transforms ?? [ENVELOPED, C14N],
      digestAlgorithm: faults.digest ?? 'http://www.w3.org/2001/04/xmlenc#sha256',
    });
    signed.computeSignature(xml, {
      prefix: 'ds',
      location: { reference: `${element}/*[local-name(.)='Issuer']`, action: 'after' },
    });
    return signed.getSignedXml();
  }

  /** The page of the stand-in, which signs in whoever is asked for and goes straight back. For tests with a browser. */
  page(address: string, email: string, faults: SamlFaults = {}): string {
    const asked = StandInSaml.read(address);
    const relay = new URL(address).searchParams.get('RelayState') ?? '';
    return `<!doctype html><title>Stand-in provider</title><form method="post" action="${asked.acs}">
      <input type="hidden" name="SAMLResponse" value="${this.answer({ ...asked, email }, faults)}">
      <input type="hidden" name="RelayState" value="${plain(relay)}"></form><script>document.forms[0].submit()</script>`;
  }
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
export interface OidcFaults {
  /** Claims to change or, with undefined, to leave out. */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  /** Signs with a key that is not in the published set. */
  strangeKey?: boolean;
  /** What the published document says instead. */
  document?: Record<string, unknown>;
  info?: Record<string, unknown>;
}
interface Asking {
  email: string;
  nonce: string;
  challenge: string;
  redirect: string;
}
/** An OpenID Connect provider that answers requests without a network. */
export class StandInOidc {
  readonly issuer: string;
  readonly clientId = 'churngrid-made-up';
  readonly secret = 'made-up-client-secret';
  faults: OidcFaults = {};
  /** Set to make every request fail, as if it were down. */
  down = false;
  readonly #pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly #codes = new Map<string, Asking>();
  constructor(issuer = 'https://id.harbour.example') {
    this.issuer = issuer;
  }

  /** Signs somebody in at the address they were sent to, and gives the address they are sent back to. */
  approve(address: string, email: string): string {
    const asked = new URL(address).searchParams;
    const code = randomBytes(16).toString('hex');
    const get = (name: string) => asked.get(name) ?? '';
    this.#codes.set(code, {
      email,
      nonce: get('nonce'),
      challenge: get('code_challenge'),
      redirect: get('redirect_uri'),
    });
    const back = new URL(get('redirect_uri'));
    back.search = new URLSearchParams({ code, state: get('state') }).toString();
    return back.href;
  }

  async send(request: { url: string; headers?: Record<string, string>; body?: string | Uint8Array }) {
    if (this.down) throw new Error('The stand-in provider is down');
    const url = new URL(request.url);
    if (url.origin !== new URL(this.issuer).origin) throw new Error(`Nobody answers at ${url.origin}`);
    const say = (status: number, body: object) => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (url.pathname.endsWith('/.well-known/openid-configuration'))
      return say(200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        userinfo_endpoint: `${this.issuer}/userinfo`,
        jwks_uri: `${this.issuer}/keys`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        ...this.faults.document,
      });
    if (url.pathname.endsWith('/keys'))
      return say(200, {
        keys: [{ ...this.#pair.publicKey.export({ format: 'jwk' }), kid: 'one', use: 'sig', alg: 'RS256' }],
      });
    if (url.pathname.endsWith('/token')) return this.#token(new URLSearchParams(String(request.body)), say);
    if (url.pathname.endsWith('/userinfo')) return say(200, { sub: 'made-up-person', ...this.faults.info });
    return say(404, {});
  }

  #token(form: URLSearchParams, say: (status: number, body: object) => { status: number }) {
    const asked = this.#codes.get(form.get('code') ?? '');
    this.#codes.delete(form.get('code') ?? '');
    const verifier = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (form.get('client_secret') !== this.secret) return say(401, { error: 'invalid_client' }) as never;
    if (!asked || asked.challenge !== verifier || asked.redirect !== form.get('redirect_uri'))
      return say(400, { error: 'invalid_grant' }) as never;
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: this.issuer,
      aud: this.clientId,
      sub: 'made-up-person',
      iat: now,
      exp: now + 300,
      auth_time: now,
      nonce: asked.nonce,
      email: asked.email,
      email_verified: true,
      name: 'Robin Hale',
      ...this.faults.claims,
    };
    const key: KeyObject = this.faults.strangeKey
      ? generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
      : this.#pair.privateKey;
    const text = `${part({ alg: 'RS256', kid: 'one', ...this.faults.header })}.${part(claims)}`;
    const token = `${text}.${sign('sha256', Buffer.from(text), key).toString('base64url')}`;
    return say(200, { access_token: 'made-up', token_type: 'Bearer', id_token: token }) as never;
  }
}
