import { X509Certificate } from 'node:crypto';
import type { SignOnFault } from '@churngrid/contract';
import { type CacheProvider, SAML, SamlStatusError, ValidateInResponseTo } from '@node-saml/node-saml';
import { DOMParser, type Element, onWarningStopParsing } from '@xmldom/xmldom';
import { SignOnRefused, type Vouched } from './sign-on-types.ts';

const NS = {
  protocol: 'urn:oasis:names:tc:SAML:2.0:protocol',
  assertion: 'urn:oasis:names:tc:SAML:2.0:assertion',
  metadata: 'urn:oasis:names:tc:SAML:2.0:metadata',
  signature: 'http://www.w3.org/2000/09/xmldsig#',
};
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const SUCCESS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
/** What the library can check, without SHA-1 and without a shared key. */
const SIGNED_WITH = [
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
  'http://www.w3.org/2007/05/xmldsig-more#sha256-rsa-MGF1',
];
const DIGESTS = ['http://www.w3.org/2001/04/xmlenc#sha256', 'http://www.w3.org/2001/04/xmlenc#sha512'];
const TRANSFORMS = [`${NS.signature}enveloped-signature`, C14N];
/** How far two clocks may be apart. */
const SKEW = 2 * 60_000;
/** Real answers have a few dozen elements, and real metadata a few hundred. */
const MOST = { characters: 512 * 1024, tags: 5000, tag: 8000, depth: 40 };

const refuse = (fault: SignOnFault) => new SignOnRefused(fault);
const must = (ok: unknown, fault: SignOnFault): void => {
  if (!ok) throw refuse(fault);
};

/**
 * Reads XML from outside. No document type and so no entities, no comments and no other way to make two readers see
 * two texts: each of those has been a way past a signature, and no real provider needs one.
 */
function parse(xml: string): Element {
  must(xml.length <= MOST.characters, 'shape');
  const body = xml.replace(/^\uFEFF?\s*(<\?xml [^<>]*\?>)?/, '');
  must(!/<[!?]/.test(body), 'shape');
  let depth = 0;
  let attributes = 0;
  const tags = body.match(/<[^<>]*>/g) ?? [];
  must(tags.length <= MOST.tags, 'shape');
  for (const tag of tags) {
    if (tag.startsWith('</')) depth--;
    else if (!tag.endsWith('/>')) depth++;
    must(tag.length <= MOST.tag && depth <= MOST.depth, 'shape');
    const names = tag.replace(/"[^"]*"|'[^']*'/g, () => {
      attributes++;
      return '';
    });
    // No name in SAML has a character that takes two places
    must(!/[\ud800-\udfff]/.test(names), 'shape');
  }
  // One element may not be ended both as </a> and as </a >
  const ends = new Set(tags.filter((tag) => tag.startsWith('</')));
  for (const end of ends) {
    const plain = `${end.match(/^[^\s\u0085>]*/)?.[0]}>`;
    must(end === plain || !ends.has(plain), 'shape');
  }
  // A bracket anywhere else could hide a tag from this count
  must(!/[<>]/.test(body.replace(/<[^<>]*>/g, '')), 'shape');
  try {
    const root = new DOMParser({ onError: onWarningStopParsing }).parseFromString(body, 'text/xml').documentElement;
    // Of two attributes with one meaning, such as a:id and b:id where a and b are the same, the parser keeps only one
    if (root && everything(root).reduce((n, e) => n + e.attributes.length, 0) === attributes) return root;
  } catch {
    // Whatever the parser said, it is not a document
  }
  throw refuse('shape');
}

const elements = (of: Element): Element[] => Array.from(of.childNodes).filter((n): n is Element => n.nodeType === 1);
const is = (e: Element, ns: keyof typeof NS, name: string) => e.namespaceURI === NS[ns] && e.localName === name;
const inside = (of: Element | undefined, ns: keyof typeof NS, name: string) =>
  of ? elements(of).filter((e) => is(e, ns, name)) : [];
const everything = (of: Element): Element[] => [of, ...elements(of).flatMap(everything)];
const textOf = (e: Element | undefined) => (e?.textContent ?? '').trim();
/** The only one there is. */
const one = (found: Element[], fault: SignOnFault = 'shape'): Element => {
  const [first, ...more] = found;
  if (!first || more.length) throw refuse(fault);
  return first;
};

export interface SamlProvider {
  issuer: string;
  entry: string;
  certificates: string[];
}
/** What is wrong with some metadata, in words for whoever pasted it. */
export class BadMetadata extends Error {}

/** Where a provider sends people and how it signs, from the document it publishes about itself. */
export function readMetadata(xml: string): SamlProvider {
  let root: Element;
  try {
    root = parse(xml.trim());
  } catch {
    throw new BadMetadata(
      'This is not metadata that ChurnGrid can read. Use the XML that your provider gives, without comments.',
    );
  }
  if (!is(root, 'metadata', 'EntityDescriptor'))
    throw new BadMetadata('This XML does not describe an identity provider. It has to begin with EntityDescriptor.');
  const issuer = root.getAttribute('entityID')?.trim() ?? '';
  const [provider] = inside(root, 'metadata', 'IDPSSODescriptor');
  if (!issuer || issuer.length > 1000 || !provider)
    throw new BadMetadata('This describes a service, not an identity provider. Take the metadata from your provider.');
  const entry = inside(provider, 'metadata', 'SingleSignOnService')
    .find((s) => s.getAttribute('Binding') === REDIRECT)
    ?.getAttribute('Location')
    ?.trim();
  if (!entry || !URL.canParse(entry) || new URL(entry).protocol !== 'https:')
    throw new BadMetadata('The metadata has no sign-in address for HTTP-Redirect that begins https://');
  const keys = inside(provider, 'metadata', 'KeyDescriptor').filter((k) => k.getAttribute('use') !== 'encryption');
  const certificates = keys.flatMap((k) =>
    everything(k)
      .filter((e) => is(e, 'signature', 'X509Certificate'))
      .map((e) => readCertificate(textOf(e))),
  );
  if (!certificates.length) throw new BadMetadata('The metadata has no certificate for checking signatures.');
  return { issuer, entry, certificates: [...new Set(certificates)].slice(0, 10) };
}

function readCertificate(base64: string): string {
  try {
    const certificate = new X509Certificate(Buffer.from(base64, 'base64'));
    const { asymmetricKeyType: type, asymmetricKeyDetails: details } = certificate.publicKey;
    if (type === 'rsa' && (details?.modulusLength ?? 0) >= 2048) return certificate.toString();
  } catch {
    throw new BadMetadata('A certificate in the metadata cannot be read.');
  }
  throw new BadMetadata('The certificate cannot be used. It needs an RSA key of 2,048 bits or more.');
}

export interface SamlSite {
  /** Our entity ID for one organisation. An answer made for any other is refused. */
  entity: string;
  /** Where answers go. */
  acs: string;
}
interface Asked extends SamlSite {
  provider: SamlProvider;
  /** The ID of the one request this may be about. */
  request: string;
  now: Date;
}

const client = (o: Asked, more: { forceAuthn?: boolean } = {}) =>
  new SAML({
    ...more,
    entryPoint: o.provider.entry,
    idpCert: o.provider.certificates,
    idpIssuer: o.provider.issuer,
    issuer: o.entity,
    audience: o.entity,
    callbackUrl: o.acs,
    identifierFormat: null,
    disableRequestedAuthnContext: true,
    generateUniqueId: () => o.request,
    wantAssertionsSigned: true,
    // Many sign the assertion only, and that is the part that says who somebody is
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: SKEW,
    validateInResponseTo: ValidateInResponseTo.always,
    // A request is deleted when its answer comes, so no answer counts twice. The library cannot know that
    rejectReplayedAssertions: false,
    cacheProvider: onlyThis(o.request),
  });
/** The one request that an answer may name. That it is used up afterwards is seen to in the database. */
const onlyThis = (request: string): CacheProvider => {
  const get = async (key: string | null) => (key === request ? new Date().toISOString() : null);
  return { saveAsync: async () => null, getAsync: get, removeAsync: get, consumeAsync: get };
};

/** Where to send somebody. `again` asks the provider to have them sign in even if they already are. */
export const samlAddress = (o: Asked, again: boolean): Promise<string> =>
  client(o, { forceAuthn: again }).getAuthorizeUrlAsync('', undefined);

/** Checks an answer in three steps: its outline, its signature, and then only what the signature covers. */
export async function readSaml(o: Asked, given: string): Promise<Vouched> {
  must(given.length <= MOST.characters, 'shape');
  const answer = given.replace(/\s/g, '');
  must(/^[A-Za-z0-9+/]+={0,2}$/.test(answer), 'shape');
  checkOutline(o, parse(Buffer.from(answer, 'base64').toString('utf8')));
  let signed: string | undefined;
  try {
    const { profile } = await client(o).validatePostResponseAsync({ SAMLResponse: answer });
    signed = profile?.getAssertionXml?.();
  } catch (error) {
    if (error instanceof SamlStatusError) throw refuse('provider');
    const said = error instanceof Error ? error.message : '';
    if (/audience/i.test(said)) throw refuse('audience');
    if (/issuer/i.test(said)) throw refuse('issuer');
    if (/no valid subject confirmation/i.test(said)) throw refuse('time');
    if (/InResponseTo/i.test(said)) throw refuse('recipient');
    if (/expired|not yet valid|NotBefore|NotOnOrAfter/i.test(said)) throw refuse('time');
    throw refuse('signature');
  }
  must(signed, 'signature');
  return readAssertion(o, parse(signed ?? ''));
}

/** One answer with one assertion, each signed at most once and exactly there, before anything looks at a signature. */
function checkOutline(o: Asked, root: Element): void {
  must(is(root, 'protocol', 'Response') && root.getAttribute('Version') === '2.0', 'shape');
  const status = one(inside(one(inside(root, 'protocol', 'Status')), 'protocol', 'StatusCode'));
  must(status.getAttribute('Value') === SUCCESS, 'provider');
  const all = everything(root);
  const named = (name: string) => all.filter((e) => e.localName === name);
  must(!named('EncryptedAssertion').length && !named('EncryptedID').length, 'encrypted');
  const assertion = one(inside(root, 'assertion', 'Assertion'));
  must(named('Assertion').length === 1 && named('Response').length === 1, 'shape');

  const ids = all.flatMap((e) =>
    Array.from(e.attributes)
      .filter((a) => /^(xml:)?id$/i.test(a.name))
      .map((a) => a.value),
  );
  must(new Set(ids).size === ids.length, 'shape');

  const signatures = named('Signature');
  must(inside(assertion, 'signature', 'Signature').length === 1, 'signature');
  must(
    signatures.every((s) => s.parentNode === assertion || s.parentNode === root) &&
      inside(root, 'signature', 'Signature').length <= 1,
    'signature',
  );
  for (const signature of signatures) checkSignature(signature);

  const destination = root.getAttribute('Destination');
  must(!destination || destination === o.acs, 'recipient');
  must(root.getAttribute('InResponseTo') === o.request, 'recipient');
}

/** It covers exactly the element it sits in, and is made in one of the ways that are still safe. */
function checkSignature(signature: Element): void {
  const about = signature.parentNode as Element;
  const id = about.getAttribute('ID');
  const how = (e: Element) => e.getAttribute('Algorithm') ?? '';
  const info = one(inside(signature, 'signature', 'SignedInfo'), 'signature');
  const reference = one(inside(info, 'signature', 'Reference'), 'signature');
  const transforms = inside(reference, 'signature', 'Transforms').flatMap((t) => inside(t, 'signature', 'Transform'));
  must(
    id &&
      reference.getAttribute('URI') === `#${id}` &&
      everything(signature).filter((e) => e.localName === 'Reference').length === 1 &&
      !everything(signature).some((e) => e.localName === 'Object') &&
      how(one(inside(info, 'signature', 'CanonicalizationMethod'), 'signature')) === C14N &&
      SIGNED_WITH.includes(how(one(inside(info, 'signature', 'SignatureMethod'), 'signature'))) &&
      DIGESTS.includes(how(one(inside(reference, 'signature', 'DigestMethod'), 'signature'))) &&
      transforms.length === 2 &&
      transforms.every((t, i) => how(t) === TRANSFORMS[i]),
    'signature',
  );
}

const EMAIL = [
  'email',
  'mail',
  'emailaddress',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'urn:oid:0.9.2342.19200300.100.1.3',
];
const NAME = [
  'displayname',
  'http://schemas.microsoft.com/identity/claims/displayname',
  'urn:oid:2.16.840.1.113730.3.1.241',
];
const GIVEN = [
  'givenname',
  'firstname',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
  'urn:oid:2.5.4.42',
];
const FAMILY = [
  'surname',
  'lastname',
  'sn',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
  'urn:oid:2.5.4.4',
];

/** Only ever given what the signature covers. */
function readAssertion(o: Asked, assertion: Element): Vouched {
  must(is(assertion, 'assertion', 'Assertion') && assertion.getAttribute('Version') === '2.0', 'shape');
  must(textOf(one(inside(assertion, 'assertion', 'Issuer'), 'issuer')) === o.provider.issuer, 'issuer');
  const now = o.now.getTime();
  const at = (e: Element, name: string): number | undefined => {
    const text = e.getAttribute(name);
    if (!text) return undefined;
    const time = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : Number.NaN;
    must(Number.isFinite(time), 'time');
    return time;
  };
  const begun = (e: Element, name: string) => (at(e, name) ?? 0) <= now + SKEW;
  const over = (e: Element, name: string) => (at(e, name) ?? Number.POSITIVE_INFINITY) <= now - SKEW;

  const subject = one(inside(assertion, 'assertion', 'Subject'));
  const meant = inside(subject, 'assertion', 'SubjectConfirmation')
    .filter((c) => c.getAttribute('Method') === BEARER)
    .flatMap((c) => inside(c, 'assertion', 'SubjectConfirmationData'))
    .filter((d) => d.getAttribute('Recipient') === o.acs && d.getAttribute('InResponseTo') === o.request);
  must(meant.length, 'recipient');
  must(
    meant.some((d) => d.getAttribute('NotOnOrAfter') && !over(d, 'NotOnOrAfter') && begun(d, 'NotBefore')),
    'time',
  );

  const conditions = one(inside(assertion, 'assertion', 'Conditions'), 'audience');
  must(begun(conditions, 'NotBefore') && !over(conditions, 'NotOnOrAfter'), 'time');
  const audiences = inside(conditions, 'assertion', 'AudienceRestriction');
  must(
    audiences.length && audiences.every((a) => inside(a, 'assertion', 'Audience').some((x) => textOf(x) === o.entity)),
    'audience',
  );

  const statements = inside(assertion, 'assertion', 'AuthnStatement');
  must(statements.length, 'shape');
  must(!statements.some((s) => over(s, 'SessionNotOnOrAfter')), 'time');
  const ends = statements.flatMap((s) => at(s, 'SessionNotOnOrAfter') ?? []);
  const signedInAt = Math.max(...statements.map((s) => at(s, 'AuthnInstant') ?? 0));

  const said = new Map<string, string[]>();
  for (const statement of inside(assertion, 'assertion', 'AttributeStatement'))
    for (const attribute of inside(statement, 'assertion', 'Attribute')) {
      const name = (attribute.getAttribute('Name') ?? '').toLowerCase();
      const values = inside(attribute, 'assertion', 'AttributeValue').map(textOf);
      said.set(name, [...(said.get(name) ?? []), ...values.filter(Boolean)]);
    }
  const values = (names: string[]) => names.map((n) => said.get(n) ?? []).find((v) => v.length) ?? [];
  const nameId = textOf(one(inside(subject, 'assertion', 'NameID'), 'email'));
  const emails = values(EMAIL);
  return {
    // Two different ones would leave the choice to chance
    emails: [...new Set(emails.length ? emails : [nameId])],
    name: values(NAME)[0] ?? [values(GIVEN)[0], values(FAMILY)[0]].filter(Boolean).join(' '),
    signedInAt: signedInAt ? new Date(signedInAt) : undefined,
    endsAt: ends.length ? new Date(Math.min(...ends)) : undefined,
  };
}
