import { Fault } from '@churngrid/contract';
import { eq, ne, schema, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { CompaniesHouse, NoAnswer } from './companies-house.ts';
import { type EnrichParts, type LookupState, lookupState, queueLookups, service, type Workspace } from './lookups.ts';

const { companyAnswers, outsideServices, recipeAnswers, workspaces } = schema;
export interface OutsidePage {
  /** Null while it is switched off. */
  companies: (LookupState & { person: string; at: Date; known: number }) | null;
}
/** Any number would do to try a key, because a company that is not there is an answer too. */
const TRIED = '00000006';

/** Services outside ChurnGrid that a workspace can switch on, each with a key of its own (7.3 and 7.4 in the plan). */
export class Enrich {
  readonly #o: EnrichParts;
  constructor(o: EnrichParts) {
    this.#o = o;
  }

  async page(tenant: Workspace): Promise<OutsidePage> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const [row, state] = [await service(tx), await lookupState(tx)];
      if (!row || !state) return { companies: null };
      const known = await tx.$count(companyAnswers);
      return { companies: { ...state, person: row.person, at: row.createdAt, known } };
    });
  }

  /** Switches it on, or gives it another key. The key is tried first, and is never shown again. */
  async setCompanies(tenant: Workspace, form: { key: string }): Promise<void> {
    const key = form.key.trim();
    if (!/^[\x21-\x7e]{10,200}$/.test(key) || key.includes(':'))
      throw wrong('Paste the whole key, without anything around it.');
    try {
      await new CompaniesHouse(this.#o.outside, { org: tenant.orgId, job: null, key }).company(TRIED);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (error.why === 'refused')
        throw wrong('Companies House does not accept this key. Check that it is a REST key for the live environment.');
      if (error.why === 'unclear')
        throw wrong('Companies House gave an answer that ChurnGrid cannot read. Check the key, then try again.');
      // Too many questions just now says nothing against the key
      if (error.why === 'away')
        throw new Fault('not-allowed', 'Companies House does not answer at the moment. Try again in a few minutes.');
    }
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { orgId, workspaceId } = tenant;
      // One at a time, or two could both find it switched off
      await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('no key update');
      const old = await service(tx, true);
      const sealed = await this.#o.vault.seal(tx, tenant, 'connection.key', key);
      const now = { key: sealed, person: tenant.actor.id, createdAt: new Date(), problem: null, restUntil: null };
      if (old) await tx.update(outsideServices).set(now).where(eq(outsideServices.kind, 'companies'));
      else await tx.insert(outsideServices).values({ orgId, workspaceId, kind: 'companies', ...now });
      if (old) await this.#o.vault.discard(tx, old.key);
      await tell(tx, tenant, old ? 'Companies House key replaced' : 'Companies House connected');
      await queueLookups(tx, tenant, true);
    });
  }

  /** The key and every answer go at once. */
  async dropCompanies(tenant: Workspace): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const old = await service(tx, true);
      if (!old) return;
      await tx.delete(outsideServices).where(eq(outsideServices.kind, 'companies'));
      await tx.delete(companyAnswers);
      // The looks at a recipe show them too
      await tx.delete(recipeAnswers).where(ne(recipeAnswers.look, 'steps'));
      await this.#o.vault.discard(tx, old.key);
      await tell(tx, tenant, 'Companies House disconnected');
    });
  }
}
const tell = (tx: Tx, tenant: Workspace, text: string) =>
  append(tx, tenant, { type: 'connection.changed', text, ref: 'companies' });
const wrong = (message: string) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field: 'key', message }] });
