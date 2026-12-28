import {
  can,
  groupsFor,
  MAIL_GROUPS,
  type MailGroup,
  NOTICES,
  type NoticeKind,
  noticeOf,
  type Role,
} from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, isNull, schema, sql, type Tenant } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { aboutOf } from './about.ts';
import type { Workspace } from './tell.ts';

const { memberships, notifications } = schema;
/** In the menu behind the bell. */
const SHOWN = 50;

export interface Note {
  id: string;
  kind: NoticeKind;
  about: string;
  /** Whoever did it, by their ID. */
  person: string;
  /** Where it is put right, inside the workspace, and the question that it belongs to. */
  page: string;
  goal: string | null;
  at: Date;
  read: boolean;
}

/** What one person is told in the console, and what they get by email. */
export class Notifications {
  readonly #db: Db;
  constructor(o: { db: Db }) {
    this.#db = o.db;
  }

  /** Of whoever asks, what they have not read first. Somebody whose role has changed no longer sees what they could do nothing about. */
  async list(tenant: Workspace, role: Role): Promise<{ notes: Note[]; unread: number }> {
    const mine = and(
      eq(notifications.userId, tenant.actor.id),
      inArray(
        notifications.kind,
        (Object.keys(NOTICES) as NoticeKind[]).filter((k) => can(role, NOTICES[k].needs)),
      ),
    );
    return this.#db.withTenant(tenant, async (tx) => {
      const rows = await tx
        .select()
        .from(notifications)
        .where(mine)
        .orderBy(sql`${notifications.readAt} is not null`, desc(notifications.createdAt), desc(notifications.id))
        .limit(SHOWN);
      const names = await aboutOf(tx, rows);
      return {
        unread: await tx.$count(notifications, and(mine, isNull(notifications.readAt))),
        notes: rows.map(({ id, kind, ref, goalId: goal, person, createdAt, readAt }) => {
          const about = names.get(ref) ?? '';
          const page = noticeOf(kind).page(ref, about);
          return { id, kind, about, person: person ?? 'system', page, goal, at: createdAt, read: readAt !== null };
        }),
      };
    });
  }
  /** Whoever has read something here gets no email about it. */
  async read(tenant: Workspace, ids: string[]): Promise<void> {
    await this.#db.withTenant(tenant, (tx) =>
      tx
        .update(notifications)
        .set({ readAt: sql`now()`, mailAt: null })
        .where(
          and(eq(notifications.userId, tenant.actor.id), isNull(notifications.readAt), inArray(notifications.id, ids)),
        ),
    );
  }

  /** What this person can get by email from one organisation, and whether they do. */
  async choices(tenant: Tenant, role: Role): Promise<{ emails: { group: MailGroup; on: boolean }[] }> {
    const [me] = await this.#db.withTenant(tenant, (tx) =>
      tx.select({ noMail: memberships.noMail }).from(memberships).where(eq(memberships.userId, tenant.actor.id)),
    );
    // Anybody may look after somebody, whatever their role
    const groups: MailGroup[] = [...groupsFor((needs) => can(role, needs)), 'digest'];
    return { emails: groups.map((group) => ({ group, on: !me?.noMail.includes(group) })) };
  }
  async choose(tenant: Tenant, { group, on }: { group: MailGroup; on: boolean }): Promise<void> {
    const { id } = tenant.actor;
    await this.#db.withTenant(tenant, async (tx) => {
      const me = eq(memberships.userId, id);
      const [before] = await tx.select({ noMail: memberships.noMail }).from(memberships).where(me).for('update');
      if (!before || before.noMail.includes(group) !== on) return;
      const others = before.noMail.filter((g) => g !== group);
      await tx
        .update(memberships)
        .set({ noMail: on ? others : [...others, group] })
        .where(me);
      const text = `Own emails switched ${on ? 'on' : 'off'}: ${MAIL_GROUPS[group]}`;
      await append(tx, tenant, { type: group === 'digest' ? 'digest.optout' : 'member.changed', text, ref: id });
    });
  }
}
