import { type Actor, newId, type Role } from '@churngrid/contract';
import { connect, type Db, migrate, prepareRoles, schema, type Tenant } from '@churngrid/db';
import postgres from 'postgres';
import { PASSWORD, postgresServer } from './containers.ts';
import { makeDatabase } from './database.ts';

export { type MadeUpCompany, startCompaniesHouse } from './companies-house.ts';
export {
  PASSWORD,
  postgresServer,
  SQL_PASSWORD,
  strangersCertificate,
  THEIR_HOST,
  vaultServer,
} from './containers.ts';
export { makeDatabase } from './database.ts';
export { type MadeUpSheet, madeUpSheet, startGoogle, startLinks } from './google.ts';
export { type StandInHubSpot, startHubSpot } from './hubspot.ts';
export { type JevAsked, startJev } from './jev.ts';
export { type OidcFaults, type SamlFaults, type SamlSaid, StandInOidc, StandInSaml } from './providers.ts';
export { type MadeUpPayment, numberOf, startQuickBooks } from './quickbooks.ts';
export { type Received, startReceiver } from './receiver.ts';
export { startSage } from './sage.ts';
export { startEngine, startObjects, startReader } from './services.ts';
export { SoftKey, type SoftKeyFaults } from './soft-key.ts';
export {
  AMAZON,
  type AnyDatabase,
  fillTheirs,
  ROLES,
  startBucket,
  startGuard,
  startMysql,
  startPostgres,
  startSqlServer,
  type TestGuard,
  type TheirBucket,
  type TheirDatabase,
} from './theirs.ts';
export { startTogether, stopIfFails } from './together.ts';
export { type MadeUpBooks, type MadeUpInvoice, madeUpBooks, startXero } from './xero.ts';

export const ACTOR: Actor = { kind: 'person', id: 'usr_test', route: 'Console', address: null };

/** A password hash that takes a millisecond. The real one is tested by itself, at its full cost. */
export const QUICK = { memory: 1024, passes: 1, parallelism: 1, tagLength: 32 };

export interface TestDatabase {
  db: Db;
  urls: { admin: string; owner: string; app: string; privacy: string };
  /** For breaking things on purpose, as somebody with the database's own password could. */
  asAdmin<T>(work: (admin: postgres.Sql) => Promise<T>): Promise<T>;
  stop(): Promise<void>;
}

/** A database of its own on the shared server, with the real roles and migrations. It is dropped when the tests end. */
export async function startDatabase(): Promise<TestDatabase> {
  return begin(await makeDatabase(await postgresServer()));
}
/** Another one with the same in it, as a backup of that moment would be. Whoever asks has closed `t.db` before. */
export async function copyDatabase(t: TestDatabase): Promise<TestDatabase> {
  return begin(await makeDatabase(await postgresServer(), undefined, new URL(t.urls.admin).pathname.slice(1)));
}
async function begin({ admin, drop }: Awaited<ReturnType<typeof makeDatabase>>): Promise<TestDatabase> {
  // The roles belong to the whole server, so every test has to use the same passwords
  const passwords = { owner: PASSWORD, app: PASSWORD, privacy: PASSWORD };
  const as = (user: string, password: string) => {
    const url = new URL(admin);
    url.username = user;
    url.password = password;
    return url.toString();
  };
  const urls = {
    admin,
    owner: as('churngrid_owner', passwords.owner),
    app: as('churngrid_app', passwords.app),
    privacy: as('churngrid_privacy', passwords.privacy),
  };
  await oneAtATime(admin, () => prepareRoles(admin, passwords));
  await migrate(urls.owner);
  const db = connect(urls.app, { max: 20 });
  return {
    db,
    urls,
    asAdmin: async (work) => {
      const client = postgres(admin, { max: 1, onnotice: () => {} });
      try {
        return await work(client);
      } finally {
        await client.end();
      }
    },
    stop: async () => {
      await db.close();
      await drop();
    },
  };
}

/** Roles are shared by every database, and two that change one at the same moment would fail. */
export async function oneAtATime(admin: string, work: () => Promise<unknown>): Promise<void> {
  const url = new URL(admin);
  url.pathname = '/postgres';
  const server = postgres(url.toString(), { max: 1 });
  try {
    await server.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(1)`;
      await work();
    });
  } finally {
    await server.end();
  }
}

/** An audit trail as it would be had everything in it happened so many days earlier. It still fits. */
export async function ageTrail(t: TestDatabase, chain: string, days: number): Promise<void> {
  await t.asAdmin((admin) =>
    admin.begin(async (tx) => {
      const entries = await tx`select seq, prev from churngrid.ledger_entries where chain = ${chain} order by seq`;
      let prev: Buffer = entries[0]?.prev;
      for (const { seq } of entries) {
        await tx`update churngrid.ledger_entries set at = at - ${days} * interval '1 day', prev = ${prev}
                  where chain = ${chain} and seq = ${seq}`;
        const [now] = await tx`update churngrid.ledger_entries l set hash = churngrid.ledger_hash(l)
                                where chain = ${chain} and seq = ${seq} returning hash`;
        prev = now?.hash;
      }
    }),
  );
}

/** Somebody who belongs to it, for what looks at who people are. Gives their ID. */
export async function makeMember(t: TestDatabase, orgId: string, role: Role, id: string = newId('user')) {
  await t.asAdmin(async (admin) => {
    const email = `${id}@harbour.example`.toLowerCase();
    await admin`insert into churngrid.users (id, email, name) values (${id}, ${email}, 'Marta Ellis')`;
    await admin`insert into churngrid.memberships (org_id, user_id, role) values (${orgId}, ${id}, ${role})`;
  });
  return id;
}

/** A made-up organisation with one workspace. */
export async function makeTenant(db: Db, name = 'Harbour IT Support'): Promise<Required<Tenant>> {
  const orgId = newId('organisation');
  const workspaceId = newId('workspace');
  await db.withTenant({ orgId, actor: ACTOR }, async (tx) => {
    await tx.insert(schema.organisations).values({ id: orgId, name });
    await tx.insert(schema.workspaces).values({ id: workspaceId, orgId, name: `${name} main` });
  });
  return { orgId, workspaceId, actor: ACTOR };
}
