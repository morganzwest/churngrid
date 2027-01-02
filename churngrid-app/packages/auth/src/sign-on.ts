import { createHmac, X509Certificate } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { type FIRST_ROLES, newId, ROLE_NAMES, SIGN_ON_FAULTS, type SignOnFault } from '@churngrid/contract';
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  schema,
  sql,
  type Tenant,
  type Tx,
  wentBack,
} from '@churngrid/db';
import { asPeople, authenticators, passkeys, sessions, users } from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import {
  AuthFault,
  type Core,
  codeOf,
  type FieldFault,
  FORM,
  type From,
  HOUR,
  lockedFor,
  MINUTE,
  type Place,
  person,
  type Session,
  type SignedIn,
} from './core.ts';
import { settleAll } from './directory.ts';
import { findIssuer, oidcAddress, readOidc } from './oidc.ts';
import { NOT_THROUGH } from './organisations.ts';
import { BadMetadata, readMetadata, readSaml, samlAddress } from './saml.ts';
import { domainOf, fingerprint, isWritten, looksLikeEmail, newSecret, normalEmail } from './secrets.ts';
import { SignOnRefused, type Vouched } from './sign-on-types.ts';
import { count } from './tries.ts';

const { domains, invitations, memberships, scimTokens, organisations, signOns, ssoConnections } = schema;
type Provider = typeof ssoConnections.$inferSelect;
type FirstRole = (typeof FIRST_ROLES)[number];
type Kind = (typeof signOns.$inferSelect)['kind'];

const PURPOSE = 'sso.secret';
const RECORD_AT = '_churngrid';
const MOST_DOMAINS = 20;
/** How long somebody may take at the provider. The console says ten minutes too. */
const TRIP = 10 * MINUTE;
/** How new a sign-in at the provider has to be to stand for a risky change (FR-18). */
const FRESH = 5 * MINUTE;
/** Neither costs an answer about a person, so these only keep one place from asking without end. */
const ASKING = { most: 300, within: 15 * MINUTE, lockFor: 15 * MINUTE };
const LOOKING = { most: 40, within: 15 * MINUTE, lockFor: 15 * MINUTE };

export type ProviderForm =
  | { protocol: 'saml'; name: string; metadata: string }
  | { protocol: 'oidc'; name: string; issuer: string; clientId: string; secret: string };
/** Where to send the browser, and what it has to bring back. */
export interface Trip {
  address: string;
  secret: string;
}
interface Decisions {
  on?: boolean | undefined;
  required?: boolean | undefined;
  keeper?: string | undefined;
  firstRole?: FirstRole | undefined;
}
export type Outcome = { kind: Kind; fault?: SignOnFault; signedIn?: SignedIn };

const refuse = (fault: SignOnFault) => new SignOnRefused(fault);
const wrong = (field: string, message: string) => new AuthFault('form', FORM, { faults: [{ field, message }] });
const isProved = isNotNull(domains.provedAt);
/** The provider itself, without what is decided about it. */
const detailsOf = ({ protocol, issuer, entry, certificates, clientId, secretId }: Provider) => [
  ...[protocol, issuer, entry, clientId, secretId],
  certificates,
];

/** Everything one trip needs is worked out from the one secret in the browser, so there is little to keep and compare. */
const from = (secret: string, what: string) => createHmac('sha256', secret).update(what).digest('base64url');

/** Company sign-on (FR-21 to FR-24): how it is set up, and people going to the provider and coming back. */
export class SignOn {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  // ---- Setting it up

  async read(place: Place) {
    const { orgId } = place.tenant;
    return this.#in(place, async (tx) => {
      const [org] = await tx.select().from(organisations);
      const provider = await providerOf(tx);
      return {
        domains: (await tx.select().from(domains).orderBy(asc(domains.createdAt))).map((d) => ({
          name: d.name,
          proved: d.provedAt !== null,
          host: `${RECORD_AT}.${d.name}`,
          record: d.record,
        })),
        site: this.#site(orgId),
        provider: provider && {
          protocol: provider.protocol,
          name: provider.name,
          issuer: provider.issuer,
          certificates: (provider.certificates ?? []).map((pem) => {
            const { fingerprint256, validToDate } = new X509Certificate(pem);
            return { ends: fingerprint256.slice(-11), until: validToDate };
          }),
          clientId: provider.clientId,
          testedAt: provider.testedAt,
          asksAgain: provider.asksAgain,
          on: provider.isOn,
          required: provider.required,
          keeper: provider.keeper,
        },
        directory: (await tx.$count(scimTokens)) > 0,
        owners: await owners(tx),
        firstRole: org?.firstRole,
        sessionHours: org?.sessionHours,
        trustDays: org?.trustDays,
      };
    });
  }

  async addDomain(place: Place, typed: string): Promise<void> {
    this.#core.recentlyProved(place.session);
    const name = domainToASCII(typed.trim().toLowerCase().replace(/^@/, ''));
    if (
      name.length > 200 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(name)
    )
      throw wrong('name', 'Enter a domain such as harbour.example.');
    const { orgId } = place.tenant;
    await this.#in(place, async (tx) => {
      if ((await tx.$count(domains)) >= MOST_DOMAINS)
        throw wrong('name', `There are ${MOST_DOMAINS} domains already. Remove one first.`);
      const record = `churngrid-verification=${newSecret()}`;
      const made = await tx.insert(domains).values({ orgId, name, record }).onConflictDoNothing().returning();
      if (!made[0]) throw wrong('name', 'This domain is in the list already.');
      await this.#note(tx, place, `Added the domain ${name}, not proved yet`);
    });
  }

  /** Looks for the text record. Only whoever runs a domain can put one there (FR-21). */
  async checkDomain(place: Place, name: string): Promise<void> {
    this.#core.recentlyProved(place.session);
    const { orgId } = place.tenant;
    const [row] = await this.#in(place, (tx) => tx.select().from(domains).where(eq(domains.name, name)));
    if (!row) throw new AuthFault('refused', 'This domain is not in the list any more.');
    if (row.provedAt) return;
    await this.#mayAsk('text-records', orgId, LOOKING);
    const found = await this.#core.o.outside.texts(orgId, `${RECORD_AT}.${name}`).then(
      (texts) => texts.map((text) => text.trim()),
      () => {
        throw new AuthFault('refused', 'The DNS could not be asked at this moment. Try again in a minute.');
      },
    );
    if (!found.includes(row.record))
      throw new AuthFault(
        'refused',
        found.length
          ? 'There is a text record at that name, but with another value. Copy the value again.'
          : `The text record is not there yet. A new one can take an hour to appear, and sometimes longer. Check too that the name is not doubled, such as ${RECORD_AT}.${name}.${name}.`,
      );
    // Whoever proved it before has lost the domain, if their own record is not there any more
    const [held] = await this.#in(place, (tx) =>
      tx.execute<{ org_id: string }>(
        sql`select org_id from churngrid.domain_lost_by(${name}, ${sql.param(found)}::text[])`,
      ),
    );
    if (held) {
      const them = this.#outsider(held.org_id);
      await this.#core.o.db.withTenant(them, (tx) =>
        this.#drop(
          tx,
          them,
          name,
          `Lost the domain ${name}. Its text record is gone, and another organisation proved it`,
        ),
      );
    }
    try {
      await this.#in(place, async (tx) => {
        // As a directory does first
        await tx.select().from(organisations).for('no key update');
        const done = await tx
          .update(domains)
          .set({ provedAt: this.#core.o.now() })
          .where(and(eq(domains.name, name), eq(domains.record, row.record), isNull(domains.provedAt)))
          .returning();
        // It may have been removed, or proved by a second click, while the DNS was asked
        if (!done[0]) return;
        const settled = await settleAll(tx);
        await this.#note(tx, place, `Proved the domain ${name}`);
        for (const note of settled) await append(tx, place.tenant, note);
      });
    } catch (error) {
      // Said only now, to somebody who has shown that the domain is theirs
      if (codeOf(error) !== '23505') throw error;
      throw new AuthFault(
        'refused',
        'Another organisation has proved this domain already. It has to remove it here, or in the DNS, first.',
      );
    }
  }

  /** Without a proved domain nobody could come through, so with the last one sign-on goes off. */
  async removeDomain(place: Place, name: string): Promise<void> {
    this.#core.recentlyProved(place.session);
    await this.#in(place, async (tx) => {
      const [row] = await tx.select().from(domains).where(eq(domains.name, name));
      if (row?.provedAt) this.#notThrough(place.session);
      if (row) await this.#drop(tx, place.tenant, name, `Removed the domain ${name}`);
    });
  }
  async #drop(tx: Tx, tenant: Tenant, name: string, text: string): Promise<void> {
    const note = (what: string) => append(tx, tenant, { type: 'sso.changed', text: what });
    // The provider first, as everywhere, so that two changes at once wait for each other and never both
    await tx.select().from(ssoConnections).for('update');
    const [gone] = await tx.delete(domains).where(eq(domains.name, name)).returning();
    if (!gone) return;
    await note(text);
    if (gone.provedAt) await this.#endSessions(tx, tenant.orgId);
    if (await tx.$count(domains, isProved)) return;
    const off = await tx
      .update(ssoConnections)
      .set({ isOn: false, required: false })
      .where(eq(ssoConnections.isOn, true))
      .returning();
    if (off[0]) await note('Switched company sign-on off, because no proved domain is left');
  }

  /**
   * What a provider vouched for ends with it. It may be changed because somebody has taken it over, and they would
   * otherwise stay signed in. The others only have to sign in again.
   */
  #endSessions(tx: Tx, orgId: string) {
    return asPeople(tx, () => tx.delete(sessions).where(eq(sessions.through, orgId)));
  }
  /**
   * Whoever has only the provider's word for who they are does not decide about the provider. They would end their own
   * way in, or, if somebody has taken the provider over, that of the Owner who could put it right.
   */
  #notThrough(session: Session): void {
    if (session.through) throw new AuthFault('refused', NOT_THROUGH);
  }

  /**
   * New details have to pass a test before anybody can use them (FR-23). Only an Owner gives them, because whoever
   * runs the provider can sign in as anybody here, and so as an Owner (FR-10).
   */
  async setProvider(place: Place, form: ProviderForm): Promise<void> {
    if (place.role !== 'owner')
      throw new AuthFault('refused', 'Only an Owner can change the provider, because it decides who can sign in.');
    this.#notThrough(place.session);
    this.#core.recentlyProved(place.session);
    const { tenant } = place;
    const { orgId } = tenant;
    const name = form.name.trim();
    const faults: FieldFault[] = [];
    if (!name) faults.push({ field: 'name', message: 'Give it a name that people will recognise.' });
    if (name.length > 60) faults.push({ field: 'name', message: 'Use at most 60 characters.' });
    await this.#mayAsk('provider', orgId, LOOKING);
    const found = await this.#look(orgId, form).catch((error) => {
      if (!(error instanceof AuthFault)) throw error;
      faults.push(...error.faults);
    });
    if (faults.length || !found) throw new AuthFault('form', FORM, { faults });
    await this.#in(place, async (tx) => {
      const [before] = await tx.select().from(ssoConnections).for('update');
      const secretId = 'secret' in form ? await this.#core.o.vault.seal(tx, tenant, PURPOSE, form.secret.trim()) : null;
      const blank = { entry: null, certificates: null, clientId: null, testedAt: null, isOn: false, required: false };
      const values = { ...blank, asksAgain: false, protocol: form.protocol, name, ...found, secretId };
      await tx
        .insert(ssoConnections)
        .values({ orgId, ...values })
        .onConflictDoUpdate({ target: ssoConnections.orgId, set: values });
      if (before?.secretId) await this.#core.o.vault.discard(tx, before.secretId);
      // Nobody on the way to the old provider comes back to the new one
      await tx.delete(signOns);
      const how = form.protocol === 'saml' ? 'SAML' : 'OpenID Connect';
      await this.#note(tx, place, `Saved the details of a ${how} provider. Sign-on is off until a test passes`);
      await this.#endSessions(tx, orgId);
    });
  }

  async #look(orgId: string, form: ProviderForm) {
    const send = (request: { method?: string; url: string }) => this.#core.o.outside.send(orgId, request);
    if (form.protocol === 'saml') {
      const given = form.metadata.trim();
      let xml = given;
      if (/^https:\/\/\S+$/i.test(given))
        try {
          const answer = await send({ method: 'GET', url: given });
          if (answer.status !== 200) throw new Error('No metadata');
          xml = answer.body;
        } catch {
          throw wrong(
            'metadata',
            'Nothing could be fetched from this address. Open it yourself and paste what it shows.',
          );
        }
      try {
        return readMetadata(xml);
      } catch (error) {
        if (error instanceof BadMetadata) throw wrong('metadata', error.message);
        throw error;
      }
    }
    // Many providers show the address of the document, and not the issuer it begins with
    const issuer = form.issuer.trim().replace(/\/\.well-known\/openid-configuration$/, '');
    const [clientId, secret] = [form.clientId.trim(), form.secret.trim()];
    const faults: FieldFault[] = [];
    const need = (ok: boolean, field: string, message: string) => ok || faults.push({ field, message });
    need(
      /^https:\/\/[^\s?#]+$/.test(issuer) && URL.canParse(issuer),
      'issuer',
      'Enter an address that begins https://',
    );
    need(clientId.length > 0, 'clientId', 'Enter the client ID.');
    need(secret.length > 0, 'secret', 'Enter the client secret.');
    if (faults.length) throw new AuthFault('form', FORM, { faults });
    try {
      return { issuer: await findIssuer({ issuer, clientId, secret }, send), clientId };
    } catch (error) {
      if (!(error instanceof SignOnRefused)) throw error;
      throw wrong(
        'issuer',
        error.fault === 'unreachable'
          ? 'Nothing answers at this address. Check it, or try again in a minute.'
          : 'This is not the issuer of your own organisation. Use the address that holds your organisation’s ID, not a shared one such as “common”.',
      );
    }
  }

  /** On, required, who keeps other access, and what newcomers get (FR-23, FR-24). What is not given stays as it is. */
  async set(place: Place, form: Decisions): Promise<void> {
    this.#core.recentlyProved(place.session);
    await this.#in(place, async (tx) => {
      const [now] = await tx.select().from(ssoConnections).for('update');
      // Always in this order, then the audit trail, then sessions, so that no two changes wait for each other. Somebody
      // new may be joining, which needs the organisation to stay, but not to stay the same
      const [org] = await tx.select().from(organisations).for('no key update');
      const { firstRole, ...decisions } = form;
      const asked = Object.values(decisions).some((d) => d !== undefined);
      if (!now && (form.on || form.required)) throw new AuthFault('refused', 'Add your provider’s details first.');
      const goesOff = now && asked && (await this.#decide(tx, place, now, decisions));
      if (firstRole && org?.firstRole !== firstRole) {
        await tx.update(organisations).set({ firstRole });
        await this.#note(tx, place, `People who sign on for the first time become ${ROLE_NAMES[firstRole]}`);
      }
      if (goesOff) await this.#endSessions(tx, place.tenant.orgId);
    });
  }
  /** Tells whether sign-on goes off, which ends the sessions that it made. */
  async #decide(tx: Tx, place: Place, now: Provider, form: Omit<Decisions, 'firstRole'>): Promise<boolean> {
    const isOn = form.on ?? now.isOn;
    // An older page may think that it is still on
    if (form.required && !isOn) throw new AuthFault('refused', 'Switch company sign-on on first.');
    const required = isOn && (form.required ?? now.required);
    const keeper = form.keeper || now.keeper;
    if (isOn !== now.isOn || required !== now.required || keeper !== now.keeper) this.#notThrough(place.session);
    if (isOn && !now.isOn && !now.testedAt) throw new AuthFault('refused', 'Test sign-on first. It has to work once.');
    if (isOn && !(await tx.$count(domains, isProved)))
      throw new AuthFault('refused', 'Prove that a domain is yours first.');
    // Held, so that nobody changes their role before this is saved
    if (keeper) await tx.select().from(memberships).where(eq(memberships.userId, keeper)).for('update');
    const known = await owners(tx);
    if (keeper && keeper !== now.keeper && !known.some((o) => o.id === keeper))
      throw wrong('keeper', 'Choose an Owner of this organisation.');
    if (required && !known.find((o) => o.id === keeper)?.ready)
      throw wrong('keeper', 'Choose an Owner who has a passkey, or a password and a second step.');
    await tx.update(ssoConnections).set({ isOn, required, keeper });
    if (isOn !== now.isOn) await this.#note(tx, place, `Switched company sign-on ${isOn ? 'on' : 'off'}`);
    if (required !== now.required)
      await this.#note(tx, place, `Made company sign-on ${required ? 'required' : 'optional'}`);
    if (keeper !== now.keeper) await this.#note(tx, place, 'Chose who keeps other access', keeper);
    return now.isOn && !isOn;
  }

  /** How long people stay signed in, and for how long a device can be trusted (FR-16). */
  async setRules(
    place: Place,
    form: { sessionHours?: number | undefined; trustDays?: number | undefined },
  ): Promise<void> {
    this.#core.recentlyProved(place.session);
    await this.#in(place, async (tx) => {
      const [now] = await tx.select().from(organisations).for('no key update');
      if (!now) return;
      const next = { sessionHours: form.sessionHours ?? now.sessionHours, trustDays: form.trustDays ?? now.trustDays };
      if (now.sessionHours === next.sessionHours && now.trustDays === next.trustDays) return;
      await tx.update(organisations).set(next);
      const say = (o: typeof next) => `${o.sessionHours} hours, trusted for ${o.trustDays} days`;
      const detail = { before: say(now), after: say(next) };
      await append(tx, place.tenant, { type: 'security.changed', text: 'Changed the sign-in rules', detail });
    });
  }

  // ---- Going to the provider

  /** The only thing it tells is whether a domain uses company sign-on. */
  async begin(typed: string, who: From): Promise<Trip> {
    const email = normalEmail(typed);
    if (!looksLikeEmail(email)) throw wrong('email', 'Enter a full email address.');
    await this.#mayAsk('sign-on', who.address ?? '', ASKING);
    const [found] = await this.#core.o.db.withoutTenant((tx) =>
      tx.execute<{ org_id: string }>(sql`select org_id from churngrid.sign_on_for(${domainOf(email)})`),
    );
    if (!found) throw wrong('email', 'Company sign-on is not set up for this address. Use your password instead.');
    return this.#leave(this.#outsider(found.org_id, who.address), 'sign-in', null);
  }
  async test(place: Place): Promise<Trip> {
    this.#core.recentlyProved(place.session);
    return this.#leave(place.tenant, 'test', place.session.id);
  }
  /** Before a risky change, for somebody who came this way and so has nothing else to show here (FR-18). */
  async beginAgain(session: Session, who: From): Promise<Trip> {
    if (!session.through) throw new AuthFault('refused', 'Use a code or a passkey instead.');
    const tenant: Tenant = { orgId: session.through, actor: person(session.user.id, who) };
    return this.#leave(tenant, 'again', session.id);
  }

  async #leave(tenant: Tenant, kind: Kind, sessionId: string | null): Promise<Trip> {
    const { orgId } = tenant;
    const secret = newSecret();
    const now = this.#core.o.now();
    const { db } = this.#core.o;
    // By itself, because an old one may belong to a session that is just being ended
    await db.withTenant(tenant, (tx) => tx.delete(signOns).where(lt(signOns.expiresAt, now)));
    const provider = await db.withTenant(tenant, async (tx) => {
      const found = await providerOf(tx);
      if (!found || (kind !== 'test' && !found.isOn))
        throw new AuthFault('refused', kind === 'test' ? 'Add your provider’s details first.' : SIGN_ON_FAULTS.off);
      if (kind === 'test' && !(await tx.$count(domains, isProved)))
        throw new AuthFault('refused', 'Prove that a domain is yours first.');
      const expiresAt = new Date(now.getTime() + TRIP);
      await tx.insert(signOns).values({ hash: fingerprint(secret), orgId, kind, sessionId, expiresAt });
      return found;
    });
    try {
      // A test asks for a new sign-in too, and so shows whether the provider does that
      const again = kind !== 'sign-in';
      const address =
        provider.protocol === 'saml'
          ? await samlAddress(this.#saml(provider, secret), again)
          : await oidcAddress(await this.#oidc(tenant, provider, secret), again);
      return { address, secret };
    } catch (error) {
      if (error instanceof SignOnRefused) throw new AuthFault('refused', SIGN_ON_FAULTS[error.fault]);
      throw error;
    }
  }

  // ---- Coming back

  /**
   * An answer from a provider. It counts once, only in the browser that asked, and only at the address of the
   * organisation that asked. Somebody whose provider simply sent them here is refused, because nobody asked (FR-22).
   */
  async finish(
    orgId: string,
    secret: string,
    answer: { saml: string } | { oidc: string },
    who: From,
  ): Promise<Outcome> {
    if (!secret) return { kind: 'sign-in', fault: 'old' };
    const outsider = this.#outsider(orgId, who.address);
    const { db } = this.#core.o;
    const asked = await db.withTenant(outsider, async (tx) => {
      const [row] = await tx
        .delete(signOns)
        .where(eq(signOns.hash, fingerprint(secret)))
        .returning();
      return row && row.expiresAt > this.#core.o.now() ? { ...row, provider: await providerOf(tx) } : undefined;
    });
    if (!asked) return { kind: 'sign-in', fault: 'old' };
    const { kind, provider, sessionId } = asked;
    const [who_] = sessionId
      ? await this.#core.people((tx) =>
          tx.select({ id: sessions.userId }).from(sessions).where(eq(sessions.id, sessionId)),
        )
      : [];
    const tenant = who_ ? { orgId, actor: person(who_.id, who) } : outsider;
    try {
      if (!provider || (kind !== 'test' && !provider.isOn)) throw refuse('off');
      if ((provider.protocol === 'saml') !== 'saml' in answer) throw refuse('shape');
      const said =
        'saml' in answer
          ? await readSaml(this.#saml(provider, secret), answer.saml)
          : await readOidc(await this.#oidc(tenant, provider, secret), answer.oidc);
      const [first = '', ...more] = said.emails;
      const email = normalEmail(first);
      if (more.length || !looksLikeEmail(email)) throw refuse('email');
      if (!isWritten(email, first)) throw refuse('spelling');
      return await db.withTenant(tenant, async (tx) => {
        // Somebody asked for the test before ChurnGrid went back to a backup
        if (kind === 'test' && (await wentBack(tx))) throw refuse('compares');
        // The answer took a moment to check. Held until the end, so that nothing changes under it
        const [now] = await tx
          .select()
          .from(ssoConnections)
          .for(kind === 'test' ? 'update' : 'share');
        if (!now || (kind !== 'test' && !now.isOn) || !isDeepStrictEqual(detailsOf(now), detailsOf(provider)))
          throw refuse('off');
        const names = [domainOf(email), ...(said.company ? [said.company] : [])];
        const ours = await tx
          .select()
          .from(domains)
          .where(and(inArray(domains.name, names), isProved))
          .for('share');
        if (!ours.some((d) => d.name === names[0])) throw refuse('domain');
        if (!names.every((name) => ours.some((d) => d.name === name))) throw refuse('company');
        if (kind === 'sign-in') return { kind, signedIn: await this.#comeIn(tx, orgId, email, said, who) };
        await (kind === 'test' ? this.#passed(tx, tenant, said) : this.#provedAgain(tx, orgId, sessionId, email, said));
        return { kind };
      });
    } catch (error) {
      if (!(error instanceof SignOnRefused)) throw error;
      const { fault } = error;
      await this.#core.refused(tenant, 'signin.failed', `Company sign-on refused. ${SIGN_ON_FAULTS[fault]}`);
      return { kind, fault };
    }
  }

  async #passed(tx: Tx, tenant: Tenant, said: Vouched): Promise<void> {
    await tx.update(ssoConnections).set({ testedAt: this.#core.o.now(), asksAgain: this.#isFresh(said) });
    await append(tx, tenant, { type: 'sso.changed', text: 'A test of company sign-on passed' });
  }
  #isFresh({ signedInAt }: Vouched): boolean {
    return signedInAt !== undefined && Math.abs(this.#core.o.now().getTime() - signedInAt.getTime()) <= FRESH;
  }

  async #provedAgain(tx: Tx, orgId: string, sessionId: string | null, email: string, said: Vouched): Promise<void> {
    if (!this.#isFresh(said)) throw refuse('fresh');
    await asPeople(tx, async () => {
      const [row] = await tx
        .select({ email: users.email })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.id, sessionId ?? ''), eq(sessions.through, orgId)));
      if (row?.email !== email) throw refuse('person');
      await this.#core.proved(tx, sessionId ?? '');
    });
  }

  /** Signs in a member, or makes one of somebody who is new (FR-24). */
  async #comeIn(tx: Tx, orgId: string, email: string, said: Vouched, who: From): Promise<SignedIn> {
    const now = this.#core.o.now();
    const newcomer = newId('user');
    const [org] = await tx.select().from(organisations);
    if (!org) throw refuse('off');
    const [asked] = await tx.select().from(invitations).where(eq(invitations.email, email)).for('update');
    const account = () => tx.select().from(users).where(eq(users.email, email));
    const [found] = await asPeople(tx, () => account());
    // Held. A directory that is suspending them would otherwise end their sessions just before this one is made
    const [member] = found
      ? await tx.select().from(memberships).where(eq(memberships.userId, found.id)).for('share')
      : [];
    // Held too, so that they stay this person until they are in. In the same order as a directory does it
    const [known] = await asPeople(tx, () => account().for('key share'));
    if (known?.id !== found?.id) throw refuse('old');
    if (member && member.status !== 'active') throw refuse('suspended');
    // Joining now would count as the last word about somebody who was removed since
    if (!member && (await wentBack(tx))) throw refuse('compares');
    const invited = asked && asked.expiresAt > now ? asked : undefined;
    // Those roles are never given by a provider. The link shows that an Owner or an Admin meant this person
    if (!member && (invited?.role === 'owner' || invited?.role === 'admin')) throw refuse('invited');
    const user =
      known ??
      (await asPeople(tx, async () => {
        const name = (said.name || invited?.name || email.split('@')[0] || email).trim().slice(0, 120);
        await tx.insert(users).values({ id: newcomer, email, name }).onConflictDoNothing({ target: users.email });
        const [made] = await tx.select().from(users).where(eq(users.email, email)).for('key share');
        return made;
      }));
    if (!user) throw new Error('The person was not made');
    const tenant: Tenant = { orgId, actor: person(user.id, who) };
    if (!member) {
      const role = invited?.role ?? org.firstRole;
      await tx.insert(memberships).values({ orgId, userId: user.id, role, source: 'sso' }).onConflictDoNothing();
      if (invited) await tx.delete(invitations).where(eq(invitations.id, invited.id));
      const text = `Signed on for the first time and became ${ROLE_NAMES[role]}`;
      await append(tx, tenant, { type: 'member.changed', text, ref: user.id });
    }
    const longest = org.sessionHours * HOUR;
    const lasts = Math.min(longest, (said.endsAt?.getTime() ?? Number.POSITIVE_INFINITY) - now.getTime());
    if (lasts <= 0) throw refuse('time');
    // The provider may have known them already and asked nothing, so only its own time counts for risky changes
    const provedAt = said.signedInAt && said.signedInAt < now ? said.signedInAt : undefined;
    await append(tx, tenant, { type: 'signin.ok', text: 'Signed in through company sign-on' });
    return asPeople(tx, () => this.#core.begin(tx, user, 'full', who, now, { lasts, provedAt, through: orgId }));
  }

  // ---- Small parts

  #in<T>(place: Place, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#core.o.db.withTenant(place.tenant, work);
  }
  #note(tx: Tx, place: Place, text: string, ref?: string | null) {
    return append(tx, place.tenant, { type: 'sso.changed', text, ...(ref ? { ref } : {}) });
  }
  /** Before it is known who somebody is. */
  #outsider(orgId: string, address: string | null = null): Tenant {
    return { orgId, actor: { kind: 'system', id: 'sign-on', route: 'Console', address } };
  }
  async #mayAsk(kind: string, whose: string, limit: typeof ASKING): Promise<void> {
    const now = this.#core.o.now();
    const { lockedUntil } = await this.#core.people((tx) => count(tx, kind, whose, limit, now));
    if (lockedUntil) throw lockedFor(lockedUntil, now);
  }
  /** One address for each organisation, so an answer meant for one is worth nothing at another. */
  #site(orgId: string) {
    const entity = `${this.#core.o.address}/api/sign-on/${orgId}`;
    return { entity, acs: `${entity}/saml`, redirect: `${entity}/oidc`, start: `${this.#core.o.address}/sign-in` };
  }
  #saml(p: Provider, secret: string) {
    const provider = { issuer: p.issuer, entry: p.entry ?? '', certificates: p.certificates ?? [] };
    return { ...this.#site(p.orgId), provider, request: `_${from(secret, 'saml request')}`, now: this.#core.o.now() };
  }
  async #oidc(tenant: Tenant, p: Provider, secret: string) {
    const { db, vault, outside } = this.#core.o;
    const open = (tx: Tx) => vault.open(tx, tenant, PURPOSE, p.secretId ?? '');
    return {
      provider: { issuer: p.issuer, clientId: p.clientId ?? '', secret: await db.withTenant(tenant, open) },
      redirect: this.#site(p.orgId).redirect,
      state: from(secret, 'oidc state'),
      nonce: from(secret, 'oidc nonce'),
      verifier: from(secret, 'oidc verifier'),
      send: (request: Parameters<typeof outside.send>[1]) => outside.send(p.orgId, request),
    };
  }
}

const providerOf = async (tx: Tx): Promise<Provider | null> => (await tx.select().from(ssoConnections))[0] ?? null;

/** The active Owners, and whether each could still sign in without the provider. */
async function owners(tx: Tx): Promise<{ id: string; name: string; ready: boolean }[]> {
  const ids = (
    await tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.role, 'owner'), eq(memberships.status, 'active')))
  ).map((m) => m.id);
  return asPeople(tx, async () => {
    const people = await tx.select().from(users).where(inArray(users.id, ids)).orderBy(asc(users.name));
    const apps = await tx
      .select({ id: authenticators.userId })
      .from(authenticators)
      .where(and(inArray(authenticators.userId, ids), eq(authenticators.state, 'active')));
    const keys = await tx.select({ id: passkeys.userId }).from(passkeys).where(inArray(passkeys.userId, ids));
    const has = (rows: { id: string }[], id: string) => rows.some((r) => r.id === id);
    return people.map(({ id, name, password }) => ({
      id,
      name,
      ready: has(keys, id) || (password !== null && has(apps, id)),
    }));
  });
}
