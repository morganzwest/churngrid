import { Fault } from '@churngrid/contract';
import { eq, isNotNull, ne, schema, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { over } from '@churngrid/notifications';
import { CompaniesHouse } from './companies-house.ts';
import { Jev } from './jev.ts';
import { ANY } from './lookups.ts';
import { spentOn } from './notes.ts';
import {
  change,
  type EnrichParts,
  type Kind,
  type LookupState,
  lookupState,
  NoAnswer,
  queueWork,
  service,
  type Workspace,
} from './service.ts';

const { companyAnswers, jevAnswers, outsideServices, recipeAnswers, workspaces } = schema;
/** `known`: about how many companies or notes there is an answer. */
type Connected = LookupState & { person: string; at: Date; known: number };
export interface OutsidePage {
  /** Null while it is switched off. */
  companies: Connected | null;
  /** The limit for each month and what was spent this month, in pounds. */
  jev: (Connected & { limit: number; spent: number }) | null;
}
const NAMES: Record<Kind, string> = { companies: 'Companies House', jev: 'Jev' };
const DONE = {
  companies: { on: 'connected', off: 'disconnected' },
  jev: { on: 'allowed', off: 'switched off' },
};

/** Services outside ChurnGrid that a workspace can switch on, each with a key of its own (7.3 and 7.4 in the plan). */
export class Enrich {
  readonly #o: EnrichParts;
  constructor(o: EnrichParts) {
    this.#o = o;
  }

  async page(tenant: Workspace): Promise<OutsidePage> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const one = async (kind: Kind, known: () => Promise<number>) => {
        const [row, state] = [await service(tx, kind), await lookupState(tx, kind)];
        return row && state && { ...state, person: row.person, at: row.createdAt, known: await known(), row };
      };
      const companies = await one('companies', () => tx.$count(companyAnswers));
      const jev = await one('jev', async () => {
        // Several questions may be asked about each
        const some = tx.selectDistinct({ note: jevAnswers.note }).from(jevAnswers).where(isNotNull(jevAnswers.value));
        return tx.$count(some.as('some'));
      });
      const plain = ({ row: _, ...rest }: NonNullable<typeof companies>) => rest;
      return {
        companies: companies ? plain(companies) : null,
        jev: jev ? { ...plain(jev), limit: jev.row.monthlyLimit ?? 0, spent: await spentOn(tx) } : null,
      };
    });
  }

  /** Switches it on, or gives it another key. */
  async setCompanies(tenant: Workspace, form: { key: string }): Promise<void> {
    const key = keyIn(form);
    if (key.includes(':')) throw wrong(NOT_A_KEY);
    await this.#tried('companies', 'Check that it is a REST key for the live environment.', () =>
      new CompaniesHouse(this.#o.outside, { org: tenant.orgId, job: null, key }).company(ANY),
    );
    await this.#connect(tenant, 'companies', key, {});
  }

  /** The key and every answer go at once. */
  async dropCompanies(tenant: Workspace): Promise<void> {
    await this.#disconnect(tenant, 'companies', async (tx) => {
      await tx.delete(companyAnswers);
      // The looks at a recipe show them too
      await tx.delete(recipeAnswers).where(ne(recipeAnswers.look, 'steps'));
    });
  }

  /** The same for Jev, which costs money, so there is a limit for each month (FR-59). */
  async setJev(tenant: Workspace, form: { key: string; limit: number }): Promise<void> {
    const key = keyIn(form);
    checkLimit(form.limit);
    await this.#tried('jev', 'Check it with TypeSafe.', () =>
      new Jev(this.#o.outside, { org: tenant.orgId, job: null, key }).check(),
    );
    await this.#connect(tenant, 'jev', key, { monthlyLimit: form.limit });
  }

  async limitJev(tenant: Workspace, { limit }: { limit: number }): Promise<void> {
    checkLimit(limit);
    await this.#o.db.withTenant(tenant, async (tx) => {
      const old = await service(tx, 'jev', true);
      if (!old) throw new Fault('not-found', 'Jev is switched off. Load the page again.');
      if (old.monthlyLimit === limit) return;
      // With less than before it would only stop again, and tell everybody a second time
      const waits = old.problem === 'limit' && limit > (old.monthlyLimit ?? 0);
      await change(tx, 'jev', { monthlyLimit: limit, ...(waits ? { problem: null, restUntil: null } : {}) });
      if (waits) await over(tx, 'jev', 'jev.stopped');
      await tell(tx, tenant, 'jev', `Jev’s monthly limit changed from £${old.monthlyLimit} to £${limit}`);
      if (waits) await queueWork(tx, tenant, 'jev', true);
    });
  }

  /** The key goes at once. Its answers stay, because they were paid for, and say nothing without the notes. */
  async dropJev(tenant: Workspace): Promise<void> {
    await this.#disconnect(tenant, 'jev', async () => {});
  }

  /** A key is tried before it is kept. */
  async #tried(kind: Kind, hint: string, ask: () => Promise<unknown>): Promise<void> {
    const name = NAMES[kind];
    try {
      await ask();
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (error.why === 'refused') throw wrong(`${name} does not accept this key. ${hint}`);
      if (error.why === 'unclear')
        throw wrong(`${name} gave an answer that ChurnGrid cannot read. Check the key, then try again.`);
      // Too many questions just now says nothing against the key
      if (error.why === 'away')
        throw new Fault('not-allowed', `${name} does not answer at the moment. Try again in a few minutes.`);
    }
  }

  async #connect(tenant: Workspace, kind: Kind, key: string, more: { monthlyLimit?: number }): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const { orgId, workspaceId } = tenant;
      // One at a time, or two could both find it switched off
      await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('no key update');
      const old = await service(tx, kind, true);
      const sealed = await this.#o.vault.seal(tx, tenant, 'connection.key', key);
      const now = {
        key: sealed,
        person: tenant.actor.id,
        createdAt: new Date(),
        problem: null,
        restUntil: null,
        ...more,
      };
      if (old) await change(tx, kind, now);
      else await tx.insert(outsideServices).values({ orgId, workspaceId, kind, ...now });
      if (old) await this.#o.vault.discard(tx, old.key);
      if (kind === 'jev') await over(tx, kind, 'jev.stopped');
      const most = more.monthlyLimit ? `, up to £${more.monthlyLimit} a month` : '';
      await tell(tx, tenant, kind, `${NAMES[kind]} ${old ? 'key replaced' : DONE[kind].on}${most}`);
      await queueWork(tx, tenant, kind, true);
    });
  }

  async #disconnect(tenant: Workspace, kind: Kind, more: (tx: Tx) => Promise<void>): Promise<void> {
    await this.#o.db.withTenant(tenant, async (tx) => {
      const old = await service(tx, kind, true);
      if (!old) return;
      await tx.delete(outsideServices).where(eq(outsideServices.kind, kind));
      await more(tx);
      if (kind === 'jev') await over(tx, kind, 'jev.stopped');
      await this.#o.vault.discard(tx, old.key);
      await tell(tx, tenant, kind, `${NAMES[kind]} ${DONE[kind].off}`);
    });
  }
}
/** It is never shown again. */
function keyIn(form: { key: string }): string {
  const key = form.key.trim();
  if (!/^[\x21-\x7e]{10,200}$/.test(key)) throw wrong(NOT_A_KEY);
  return key;
}
const NOT_A_KEY = 'Paste the whole key, without anything around it.';
const tell = (tx: Tx, tenant: Workspace, ref: Kind, text: string) =>
  append(tx, tenant, { type: 'connection.changed', text, ref });
const wrong = (message: string, field = 'key') =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
function checkLimit(pounds: number): void {
  if (!Number.isInteger(pounds) || pounds < 1 || pounds > 1000)
    throw wrong('Enter whole pounds, from 1 to 1,000.', 'limit');
}
