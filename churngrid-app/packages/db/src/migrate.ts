import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

const FOLDER = join(import.meta.dirname, '..', 'migrations');

/**
 * Makes the roles. Needs a database administrator, and is safe to run again. The passwords come from the installation.
 * Only one that makes its own backups has a password for that role.
 */
export async function prepareRoles(
  adminUrl: string,
  passwords: { owner: string; app: string; privacy: string; backup?: string },
): Promise<void> {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [row] = await admin<{ name: string }[]>`select quote_ident(current_database()) as name`;
    const database = row?.name;
    const role = async (name: string, password?: string) => {
      const known = await admin`select 1 from pg_roles where rolname = ${name}`;
      if (known.length === 0) await admin.unsafe(`create role ${name}`);
      const quoted =
        password === undefined
          ? undefined
          : (await admin<{ q: string }[]>`select quote_literal(${password}) as q`)[0]?.q;
      await admin.unsafe(
        `alter role ${name} nosuperuser nobypassrls nocreatedb nocreaterole noreplication ${quoted ? `login password ${quoted}` : 'nologin'}`,
      );
    };
    await role('churngrid_owner', passwords.owner);
    await role('churngrid_app', passwords.app);
    await role('churngrid_privacy', passwords.privacy);
    // It is always there, because a migration gives it a right, but nobody can sign in as it without a password
    await role('churngrid_backup', passwords.backup);
    if (passwords.backup) {
      // It copies the database as a whole and can open no table. The two functions mark a moment to go back to
      await admin.unsafe(`alter role churngrid_backup replication`);
      await admin.unsafe(
        `grant execute on function pg_create_restore_point(text), pg_switch_wal() to churngrid_backup`,
      );
    }
    await role('churngrid_ledger');
    await role('churngrid_lookup');
    await role('churngrid_auth');
    // The application has to take this role on by name, for a moment. It never holds its rights all the time
    await admin.unsafe(`grant churngrid_auth to churngrid_app with inherit false, set true`);
    // The owner hands some functions to these two, which PostgreSQL only allows for a member
    await admin.unsafe(`grant churngrid_ledger, churngrid_lookup to churngrid_owner`);
    await admin.unsafe(`revoke all on schema public from public`);
    await admin.unsafe(`revoke all on database ${database} from public`);
    await admin.unsafe(`grant connect on database ${database} to churngrid_owner, churngrid_app, churngrid_privacy`);
    if (passwords.backup) await admin.unsafe(`grant connect on database ${database} to churngrid_backup`);
    await admin.unsafe(`grant create on database ${database} to churngrid_owner`);
  } finally {
    await admin.end();
  }
}

/** Runs what has not been run, all or nothing, then refuses to finish if any table is unprotected. */
export async function migrate(ownerUrl: string, folder = FOLDER): Promise<string[]> {
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    return await owner.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('churngrid:migrate', 0))`;
      await tx.unsafe(`create schema if not exists churngrid authorization churngrid_owner;
        create table if not exists churngrid.migrations (name text primary key, fingerprint text not null, at timestamptz not null default now())`);
      const done = new Map(
        (await tx<{ name: string; fingerprint: string }[]>`select name, fingerprint from churngrid.migrations`).map(
          (m) => [m.name, m.fingerprint],
        ),
      );
      const files = readdirSync(folder)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      const ran: string[] = [];
      for (const name of files) {
        const text = readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n');
        const fingerprint = createHash('sha256').update(text).digest('hex');
        const before = done.get(name);
        if (before === fingerprint) continue;
        if (before !== undefined) throw new Error(`${name} was changed after it ran. Add a new migration instead.`);
        await tx.unsafe(text);
        await tx`insert into churngrid.migrations (name, fingerprint) values (${name}, ${fingerprint})`;
        ran.push(name);
      }
      const open = await tx<{ name: string; problem: string }[]>`select * from churngrid.unprotected()`;
      if (open.length > 0)
        throw new Error(`Unprotected tables: ${open.map((t) => `${t.name} (${t.problem})`).join(', ')}`);
      return ran;
    });
  } finally {
    await owner.end();
  }
}
