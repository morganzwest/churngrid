import { randomBytes } from 'node:crypto';
import { type Actor, newId } from '@churngrid/contract';
import { connect, type Db, migrate, prepareRoles, schema, type Tenant } from '@churngrid/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import postgres from 'postgres';

export { startObjects, startReader } from './services.ts';
export { SoftKey, type SoftKeyFaults } from './soft-key.ts';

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

/** A real PostgreSQL with the real roles and migrations. It is removed when the tests end. */
export async function startDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:18-alpine').start();
  const secret = () => randomBytes(18).toString('base64url');
  const passwords = { owner: secret(), app: secret(), privacy: secret() };
  const admin = container.getConnectionUri();
  const as = (user: string, password: string) => {
    const url = new URL(admin);
    url.username = user;
    url.password = password;
    return url.toString();
  };
  await prepareRoles(admin, passwords);
  const urls = {
    admin,
    owner: as('churngrid_owner', passwords.owner),
    app: as('churngrid_app', passwords.app),
    privacy: as('churngrid_privacy', passwords.privacy),
  };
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
      await container.stop();
    },
  };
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
