import { type SamlFaults, StandInSaml } from '@churngrid/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { BadMetadata, readMetadata, readSaml, samlAddress } from '../src/saml.ts';
import { SignOnRefused } from '../src/sign-on-types.ts';

const SITE = {
  entity: 'https://churngrid.example/api/sign-on/org_harbour',
  acs: 'https://churngrid.example/api/sign-on/org_harbour/saml',
};
const request = '_the-one-we-made';
const said = { ...SITE, request, email: 'robin@harbour.example' };
let theirs: StandInSaml;
let stranger: StandInSaml;
beforeAll(async () => {
  [theirs, stranger] = await Promise.all([StandInSaml.make(), StandInSaml.make()]);
});
const asked = (now = new Date()) => ({ ...SITE, provider: readMetadata(theirs.metadata()), request, now });
/** Everything about the answer, or the word for why it was refused. */
const read = (answer: string, now?: Date) =>
  readSaml(asked(now), answer).catch((e) => {
    if (e instanceof SignOnRefused) return e.fault;
    throw e;
  });
const refused = (faults: SamlFaults) => read(theirs.answer(said, faults));
const xmlOf = (answer: string) => Buffer.from(answer, 'base64').toString();
const pack = (xml: string) => Buffer.from(xml).toString('base64');
const attribute = (name: string, ...values: string[]) =>
  `<saml:Attribute Name="${name}">${values.map((v) => `<saml:AttributeValue>${v}</saml:AttributeValue>`).join('')}</saml:Attribute>`;

describe('a good answer', () => {
  it('says who it is about', async () => {
    const { signedInAt, ...rest } = (await read(theirs.answer(said))) as Exclude<
      Awaited<ReturnType<typeof read>>,
      string
    >;
    expect(rest).toEqual({ emails: ['robin@harbour.example'], name: 'Robin Hale', endsAt: undefined });
    expect(Math.abs((signedInAt?.getTime() ?? 0) - Date.now())).toBeLessThan(5000);
  });
  it('may have both parts signed', async () => {
    expect(await refused({ signs: ['assertion', 'response'] })).toMatchObject({ emails: [said.email] });
  });
  it.each([
    [
      'of Entra ID',
      attribute('http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'one@harbour.example') +
        attribute('http://schemas.microsoft.com/identity/claims/displayname', 'One Person'),
      'one@harbour.example',
      'One Person',
    ],
    [
      'with a given and a family name',
      attribute('Email', 'two@harbour.example') + attribute('firstName', 'Two') + attribute('lastName', 'People'),
      'two@harbour.example',
      'Two People',
    ],
    ['with nothing but the name of the subject', '', said.email, ''],
    [
      'with several emails',
      attribute('email', 'a@harbour.example', 'b@harbour.example'),
      'a@harbour.example,b@harbour.example',
      '',
    ],
  ])('may use the names %s', async (_, attributes, email, name) => {
    const found = (await refused({ attributes })) as { emails: string[]; name: string };
    expect([found.emails.join(), found.name]).toEqual([email, name]);
  });
  it.each([
    ['a byte order mark', '\uFEFF'],
    ['a blank line', '\n'],
    ['both and an XML declaration', '\uFEFF\n<?xml version="1.0" encoding="UTF-8"?>\n'],
  ])('may begin with %s', async (_, start) => {
    expect(await refused({ after: (x) => start + x })).toMatchObject({ emails: [said.email] });
  });
  it('can end the session early', async () => {
    const found = (await refused({ sessionUntil: 30 })) as { endsAt?: Date };
    expect(((found.endsAt?.getTime() ?? 0) - Date.now()) / 60_000).toBeCloseTo(30, 0);
  });
});

describe('an answer that was tampered with', () => {
  it('is refused when nothing is signed, or only the outside', async () => {
    expect(await refused({ signs: [] })).toBe('signature');
    expect(await refused({ signs: ['response'] })).toBe('signature');
  });
  it('is refused when somebody else signed it', async () => {
    expect(await read(stranger.answer(said))).toBe('signature');
  });
  it('is refused when a letter changed after it was signed', async () => {
    expect(await refused({ after: (x) => x.replaceAll('robin@', 'marta@') })).toBe('signature');
  });
  it('is refused when the certificate inside it is to be believed', async () => {
    const other = xmlOf(stranger.answer(said));
    const inside = `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${stranger.certificate.replace(/-----[^-]+-----|\s/g, '')}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>`;
    expect(await read(pack(other.replace('</ds:Signature>', inside)))).toBe('signature');
  });
  it('is refused with two signatures on one part', async () => {
    const twice = (x: string) => x.replace(/<ds:Signature .*?<\/ds:Signature>/s, (s) => s + s);
    expect(await refused({ after: twice })).toBe('signature');
  });
  // Each hides the real, signed assertion somewhere and puts a false one where it might be read
  it.each<[string, (signed: string, assertion: string, forged: string) => string]>([
    ['before the real one', (x, a, f) => x.replace(a, f + a)],
    ['after the real one', (x, a, f) => x.replace(a, a + f)],
    ['around the real one', (x, a, f) => x.replace(a, f.replace('</saml:Assertion>', `${a}</saml:Assertion>`))],
    [
      'with the real one in its signature',
      (x, a, f) => x.replace(a, f.replace('</ds:Signature>', `<ds:Object>${a}</ds:Object></ds:Signature>`)),
    ],
    [
      'with the real one in an extension',
      (x, a, f) => x.replace(a, f).replace('<samlp:Status>', `<samlp:Extensions>${a}</samlp:Extensions><samlp:Status>`),
    ],
    ['with the same ID', (x, a, f) => x.replace(a, f.replace(/ID="[^"]+"/, a.match(/ID="[^"]+"/)?.[0] ?? '') + a)],
    [
      'as the root, with the real answer inside',
      (x, _, f) => `${x.slice(0, x.indexOf('<saml:Issuer>'))}${x}${f}</samlp:Response>`,
    ],
  ])('is refused with a false assertion %s', async (_, wrap) => {
    const signed = xmlOf(theirs.answer(said));
    const assertion = signed.match(/<saml:Assertion.*<\/saml:Assertion>/s)?.[0] ?? '';
    const forged = assertion.replaceAll('robin@', 'marta@').replace(/ID="_assertion/, 'ID="_forged');
    const wrapped = wrap(signed, assertion, forged);
    expect(wrapped).toContain('marta@');
    expect(['shape', 'signature']).toContain(await read(pack(wrapped)));
  });
  it('is refused with a comment in the name', async () => {
    const comment = (x: string) =>
      x.replaceAll('robin@harbour.example', 'robin@harbour.example<!-- -->.attacker.example');
    expect(await refused({ before: comment })).toBe('shape');
    expect(await refused({ after: comment })).toBe('shape');
  });
  it.each([
    ['entities that grow', '<!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>'],
    ['a file from the server', '<!DOCTYPE r [<!ENTITY a SYSTEM "file:///etc/passwd">]>'],
    ['a processing instruction', '<?php echo 1 ?>'],
  ])('is refused with %s', async (_, start) => {
    expect(await refused({ after: (x) => start + x })).toBe('shape');
  });
  it('is refused when it is not XML, not base64, far too deep or far too long', async () => {
    expect(await read(pack('hello'))).toBe('shape');
    expect(await read('%%%')).toBe('shape');
    expect(await read(pack(`${'<a>'.repeat(60)}${'</a>'.repeat(60)}`))).toBe('shape');
    expect(await read(pack(`<a>${'<b/>'.repeat(6000)}</a>`))).toBe('shape');
    expect(await read('A'.repeat(600_000))).toBe('shape');
    expect(await read(pack('<a><b></a>'))).toBe('shape');
    expect(await read(pack('<a b="1" b="2"/>'))).toBe('shape');
    // Brackets that would make deep look flat
    expect(await read(pack(`${'<a b="/>">'.repeat(60)}${'</a>'.repeat(60)}`))).toBe('shape');
  });
  // The signed part is whole in each of these
  it.each<[string, (x: string) => string]>([
    ['text before it', (x) => `x${x}`],
    ['text after it', (x) => `${x}x`],
    ['CDATA after it', (x) => `${x}<![CDATA[x]]>`],
    ['a second root', (x) => `${x}<a/>`],
    ['a prefix that is not declared', (x) => x.replace('<samlp:Status>', '<samlp:Status><p:a/>')],
    ['an attribute without quotes', (x) => x.replace('<samlp:Status>', '<samlp:Status a=1>')],
    ['a name with a character that takes two places', (x) => x.replace('<samlp:Status>', '<samlp:Status a😀="1">')],
    ['a name ended in two ways', (x) => x.replace('</saml:Issuer>', '</saml:Issuer >')],
    [
      'an ID that hides another',
      (x) =>
        x.replace(
          '<samlp:Status>',
          '<samlp:Status xml:id="_a" xmlns:q="http://www.w3.org/XML/1998/namespace" q:id="_b">',
        ),
    ],
  ])('is refused with %s', async (_, after) => {
    expect(await refused({ after })).toBe('shape');
  });
  it('is refused when a signature is about a part without an ID', async () => {
    const without = (x: string) =>
      x.replace(/ ID="_response[^"]+"/, '').replace(/URI="#_response[^"]+"/, 'URI="#null"');
    expect(await refused({ signs: ['assertion', 'response'], after: without })).toBe('signature');
  });
  it('is refused at once, however it is made to be slow', async () => {
    const most = 190_000;
    const started = performance.now();
    for (const text of [
      `A${' '.repeat(250_000)}!`,
      `${'A'.repeat(250_000)}!`,
      pack('<'.repeat(most)),
      pack(`<a ${'<'.repeat(most)}`),
      pack(`<a${' '.repeat(most)}`),
      pack(`<a ${'b '.repeat(most / 2)}/>`),
      pack(`<a>${'<b '.repeat(most / 3)}`),
      pack(`<a ${Array.from({ length: 900 }, (_, i) => `a${i}=""`).join(' ')}/>`),
      pack(`<a>${'&amp;'.repeat(most / 5)}</a>`),
      pack(`<?xml ${'?'.repeat(most)}`),
      pack(`<a>${'<b xmlns="urn:b"/>'.repeat(4900)}</a>`),
    ])
      expect(await read(text)).toBe('shape');
    expect(performance.now() - started).toBeLessThan(2000);
  });
  it.each<[string, SamlFaults]>([
    ['SHA-1 for the signature', { algorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1' }],
    ['SHA-1 for the digest', { digest: 'http://www.w3.org/2000/09/xmldsig#sha1' }],
    [
      'a transform that drops comments',
      {
        transforms: [
          'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
          'http://www.w3.org/2001/10/xml-exc-c14n#WithComments',
        ],
      },
    ],
  ])('is refused with %s', async (_, faults) => {
    expect(await refused(faults)).toBe('signature');
  });
  it('is refused when a shared key is made of the public certificate', async () => {
    const shared = (x: string) =>
      x.replace('http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', 'http://www.w3.org/2000/09/xmldsig#hmac-sha1');
    expect(await refused({ after: shared })).toBe('signature');
  });
});

describe('an answer that is not for here and now', () => {
  it.each<[string, SamlFaults, string]>([
    ['for another service', { audience: 'https://other.example' }, 'audience'],
    ["for another organisation's address", { recipient: SITE.acs.replace('harbour', 'northgate') }, 'recipient'],
    ['about another request', { about: '_another' }, 'recipient'],
    ['from another provider', { issuer: 'https://id.northgate.example' }, 'issuer'],
    ['that ran out', { from: -20, until: -5 }, 'time'],
    ['that is not valid yet', { from: 10, until: 20 }, 'time'],
    ['of a session that ended', { sessionUntil: -5 }, 'time'],
    ['that says no', { status: 'Responder' }, 'provider'],
  ])('is refused %s', async (_, faults, why) => {
    expect(await refused(faults)).toBe(why);
  });
  it('is refused when the answer names the request but the assertion does not', async () => {
    const outer = { ...said, request: '_another' };
    const swap = (x: string) => x.replace(/InResponseTo="_another"/, `InResponseTo="${request}"`);
    expect(await read(theirs.answer(outer, { after: swap }))).toBe('recipient');
  });
  it.each<[string, (x: string) => string, string]>([
    ['without conditions', (x) => x.replace(/<saml:Conditions.*<\/saml:Conditions>/s, ''), 'audience'],
    [
      'without an audience',
      (x) => x.replace(/<saml:AudienceRestriction>.*<\/saml:AudienceRestriction>/s, ''),
      'audience',
    ],
    [
      'with a second audience that is not us',
      (x) =>
        x.replace(
          '</saml:Conditions>',
          '<saml:AudienceRestriction><saml:Audience>https://other.example</saml:Audience></saml:AudienceRestriction></saml:Conditions>',
        ),
      'audience',
    ],
    [
      'without confirmation of the subject',
      (x) => x.replace(/<saml:SubjectConfirmation .*<\/saml:SubjectConfirmation>/s, ''),
      'recipient',
    ],
    [
      'without an end',
      (x) => x.replace(/<saml:SubjectConfirmationData NotOnOrAfter="[^"]+"/, '<saml:SubjectConfirmationData'),
      'time',
    ],
    [
      'without saying when they signed in',
      (x) => x.replace(/<saml:AuthnStatement.*<\/saml:AuthnStatement>/s, ''),
      'shape',
    ],
    ['without a subject', (x) => x.replace(/<saml:Subject>.*<\/saml:Subject>/s, ''), 'recipient'],
    [
      'with an encrypted assertion',
      (x) => x.replace('<samlp:Status>', '<saml:EncryptedAssertion/><samlp:Status>'),
      'encrypted',
    ],
  ])('is refused %s, even with a good signature', async (_, before, why) => {
    expect(await refused({ before })).toBe(why);
  });
});

it('may be signed with any certificate of the provider, as when one takes over from another', async () => {
  const provider = readMetadata(theirs.metadata());
  const certificates = [...readMetadata(stranger.metadata()).certificates, ...provider.certificates];
  const both = { ...asked(), provider: { ...provider, certificates } };
  expect(await readSaml(both, theirs.answer(said))).toMatchObject({ emails: [said.email] });
});

describe('metadata', () => {
  const fault = (xml: string) => {
    try {
      readMetadata(xml);
      return 'read';
    } catch (e) {
      return e instanceof BadMetadata ? e.message : String(e);
    }
  };
  it('gives the address, the issuer and the certificate', () => {
    expect(readMetadata(theirs.metadata())).toEqual({
      issuer: theirs.issuer,
      entry: theirs.entry,
      certificates: [expect.stringContaining('BEGIN CERTIFICATE')],
    });
  });
  it('is refused with text after it', () => {
    expect(fault(`${theirs.metadata()}x`)).toContain('not metadata');
  });
  it('may begin with a byte order mark or a blank line', () => {
    for (const start of ['\uFEFF', '\n', '\uFEFF\n']) expect(fault(start + theirs.metadata())).toBe('read');
  });
  it('says what is wrong with anything else', () => {
    expect(fault('hello')).toContain('not metadata');
    expect(fault(`<!DOCTYPE a>${theirs.metadata()}`)).toContain('not metadata');
    expect(fault('<a/>')).toContain('EntityDescriptor');
    expect(fault(theirs.metadata().replaceAll('IDPSSO', 'SPSSO'))).toContain('describes a service');
    expect(fault(theirs.metadata('http://id.harbour.example/saml'))).toContain('begins https://');
    expect(fault(theirs.metadata('javascript:alert(1)'))).toContain('begins https://');
    expect(fault(theirs.metadata().replace(/<ds:X509Certificate>.*?</s, '<ds:X509Certificate>AAAA<'))).toContain(
      'cannot be read',
    );
    expect(fault(theirs.metadata().replace(/<md:KeyDescriptor.*<\/md:KeyDescriptor>/s, ''))).toContain(
      'no certificate',
    );
  });
});

it('sends people to the provider with one request that names where to answer', async () => {
  const address = await samlAddress(asked(), true);
  expect(address.startsWith(`${theirs.entry}?SAMLRequest=`)).toBe(true);
  expect(StandInSaml.read(address)).toEqual({ request, ...SITE, again: true });
  expect(StandInSaml.read(await samlAddress(asked(), false)).again).toBe(false);
});
