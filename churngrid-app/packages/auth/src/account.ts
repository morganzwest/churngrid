import { and, desc, eq, gt, isNull, ne } from '@churngrid/db';
import { authenticators, passkeys, recoveryCodes, sessions, trustedDevices } from '@churngrid/db/people';
import { type Core, type From, MINUTE, type Session } from './core.ts';

/** What a person sees and can end under Your account (FR-19). */
export class Account {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  async read(session: Session) {
    const { id: userId } = session.user;
    const now = this.#core.o.now();
    const { trustDays } = await this.#core.limits(userId);
    const trustedSince = new Date(now.getTime() - trustDays * 24 * 60 * MINUTE);
    return this.#core.people(async (tx) => {
      const [app] = await tx
        .select({ since: authenticators.createdAt })
        .from(authenticators)
        .where(and(eq(authenticators.userId, userId), eq(authenticators.state, 'active')));
      return {
        authenticatorSince: app?.since ?? null,
        recoveryCodesLeft: await tx.$count(
          recoveryCodes,
          and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)),
        ),
        passkeys: await tx
          .select({ id: passkeys.id, name: passkeys.name, addedAt: passkeys.createdAt, usedAt: passkeys.usedAt })
          .from(passkeys)
          .where(eq(passkeys.userId, userId))
          .orderBy(passkeys.createdAt),
        devices: await tx
          .select({
            id: trustedDevices.id,
            device: trustedDevices.device,
            trustedAt: trustedDevices.createdAt,
            usedAt: trustedDevices.seenAt,
          })
          .from(trustedDevices)
          .where(and(eq(trustedDevices.userId, userId), gt(trustedDevices.createdAt, trustedSince)))
          .orderBy(desc(trustedDevices.seenAt)),
        sessions: (
          await tx
            .select()
            .from(sessions)
            .where(and(eq(sessions.userId, userId), eq(sessions.strength, 'full'), gt(sessions.expiresAt, now)))
            .orderBy(desc(sessions.seenAt))
        ).map((s) => ({
          id: s.id,
          device: s.device,
          address: s.address,
          startedAt: s.createdAt,
          seenAt: s.seenAt,
          here: s.id === session.id,
        })),
      };
    });
  }

  /** Signs out one other place, or all of them when no ID is given. */
  async endSessions(session: Session, from: From, id?: string): Promise<number> {
    const { id: userId } = session.user;
    const ended = await this.#core.people((tx) =>
      tx
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.id, session.id), id ? eq(sessions.id, id) : undefined))
        .returning({ id: sessions.id }),
    );
    const { length } = ended;
    if (length)
      await this.#core.tell(
        userId,
        from,
        'session.ended',
        `Signed out ${length} other device${length === 1 ? '' : 's'}`,
      );
    return length;
  }

  async forgetDevice(session: Session, id: string, from: From): Promise<void> {
    const gone = await this.#core.people((tx) =>
      tx
        .delete(trustedDevices)
        .where(and(eq(trustedDevices.id, id), eq(trustedDevices.userId, session.user.id)))
        .returning({ id: trustedDevices.id }),
    );
    if (gone[0]) await this.#core.tell(session.user.id, from, 'session.ended', 'Stopped trusting a device');
  }
}
