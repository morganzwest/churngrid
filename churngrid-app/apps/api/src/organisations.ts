import { GROUP_ROLES, type Trip } from '@churngrid/auth';
import {
  APPROVED_KINDS,
  AUDIT_GROUPS,
  type AuditGroup,
  ColumnType,
  FIRST_ROLES,
  FileChoices,
  KEY_DAYS,
  KEY_PERMISSIONS,
  type KeyPermission,
  MAIL_GROUPS,
  type MailGroup,
  ROLES,
  SIGN_INS,
  WEBHOOK_EVENTS,
  type WebhookEvent,
  Writing,
} from '@churngrid/contract';
import { z } from 'zod';
import { actions } from './actions.ts';
import { digest } from './digest.ts';
import { health } from './health.ts';
import { hubspot } from './hubspot.ts';
import { maps } from './maps.ts';
import { models } from './models.ts';
import { outside } from './outside.ts';
import { privacy } from './privacy.ts';
import { questions } from './questions.ts';
import { recipes } from './recipes.ts';
import { reports } from './reports.ts';
import { inside, known, mayReach, nothing, type Route, route, text } from './route.ts';
import { scores } from './scores.ts';
import { watching } from './watching.ts';

const id = z.strictObject({ id: text });

const filter = {
  group: z.enum(Object.keys(AUDIT_GROUPS) as [AuditGroup]).optional(),
  actor: z.string().max(80).optional(),
  days: z.coerce.number().int().min(1).max(3660).optional(),
  search: z.string().trim().max(200).optional(),
};
/** The organisation's trail, and each workspace's (FR-108). */
const trail: Record<string, Route<unknown>> = {
  'GET /audit': route(
    'audit',
    z.strictObject({ ...filter, before: z.coerce.number().int().positive().optional() }),
    ({ auth }, place, form) => auth.trail.read(place, form),
  ),
  'GET /audit/people': route('audit', nothing, ({ auth }, place) => auth.trail.people(place)),
  'POST /audit/check': route('audit', nothing, ({ auth }, place) => auth.trail.check(place)),
  'POST /audit/copy': route(
    'audit',
    z.strictObject(filter),
    async ({ auth }, place, form) =>
      new Response(await auth.trail.copy(place, form), { headers: { 'content-type': 'application/x-ndjson' } }),
  ),
};
/**
 * Sends the browser to an identity provider. The provider answers from its own site, by a form or a link, and a cookie
 * that stays at home would not come back with it. So this one may travel, is worth nothing by itself, and is used once.
 */
export const TRIP = '__Host-churngrid-sign-on';
export const leave = ({ address, secret }: Trip) =>
  Response.json(
    { address },
    { headers: { 'set-cookie': `${TRIP}=${secret}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=None` } },
  );
const done = { saved: true };
/** Company sign-on (FR-21 to FR-24), and the rules for signing in (FR-16). */
const signOn: Record<string, Route<unknown>> = {
  'GET /sign-on': route('team', nothing, ({ auth }, place) => auth.signOn.read(place)),
  'POST /sign-on/domains': route('team', z.strictObject({ name: text }), async ({ auth }, place, form) => {
    await auth.signOn.addDomain(place, form.name);
    return done;
  }),
  'POST /sign-on/domains/check': route('team', z.strictObject({ name: text }), async ({ auth }, place, form) => {
    await auth.signOn.checkDomain(place, form.name);
    return done;
  }),
  'POST /sign-on/domains/remove': route('team', z.strictObject({ name: text }), async ({ auth }, place, form) => {
    await auth.signOn.removeDomain(place, form.name);
    return done;
  }),
  'POST /sign-on/provider': route(
    'team',
    z.union([
      z.strictObject({ protocol: z.literal('saml'), name: text, metadata: z.string().max(60_000) }),
      z.strictObject({
        protocol: z.literal('oidc'),
        name: text,
        issuer: text,
        clientId: text,
        secret: z.string().max(2000),
      }),
    ]),
    async ({ auth }, place, form) => {
      await auth.signOn.setProvider(place, form);
      return done;
    },
  ),
  'POST /sign-on/test': route('team', nothing, async ({ auth }, place) => leave(await auth.signOn.test(place))),
  'POST /sign-on/switch': route(
    'team',
    z.strictObject({
      on: z.boolean().optional(),
      required: z.boolean().optional(),
      keeper: text.optional(),
      firstRole: z.enum(FIRST_ROLES).optional(),
    }),
    async ({ auth }, place, form) => {
      await auth.signOn.set(place, form);
      return done;
    },
  ),
  'POST /sign-in-rules': route(
    'team',
    z.strictObject({
      sessionHours: z.union([z.literal(4), z.literal(8), z.literal(12), z.literal(24)]).optional(),
      trustDays: z.union([z.literal(0), z.literal(7), z.literal(30)]).optional(),
    }),
    async ({ auth }, place, form) => {
      await auth.signOn.setRules(place, form);
      return done;
    },
  ),
};
/** The company's directory (FR-25, FR-26). What it asks for itself is in `scim.ts`. */
const directory: Record<string, Route<unknown>> = {
  'GET /directory': route('team', nothing, ({ auth }, place) => auth.directory.read(place)),
  'POST /directory/tokens': route('team', nothing, ({ auth }, place) => auth.directory.addToken(place)),
  'POST /directory/tokens/remove': route('team', id, async ({ auth }, place, form) => {
    await auth.directory.removeToken(place, form.id);
    return done;
  }),
  'POST /directory/groups': route(
    'team',
    z.strictObject({ id: text, role: z.enum(GROUP_ROLES).nullable() }),
    async ({ auth }, place, form) => {
      await auth.directory.setGroupRole(place, form.id, form.role);
      return done;
    },
  ),
};
const source = z.strictObject({ id: text });
const columns = z
  .array(z.strictObject({ name: z.string().max(80), type: ColumnType, writing: Writing, keep: z.boolean() }))
  .min(1)
  .max(200);
const chosen = {
  name: text,
  tables: z
    .array(z.strictObject({ name: z.string().max(200).nullable(), columns, partly: z.boolean().optional() }))
    .max(200),
};
/** Where data comes from (FR-32 to FR-48). */
const sources: Record<string, Route<unknown>> = {
  'GET /sources': route('read', nothing, ({ sources }, place) => sources.list(inside(place))),
  'GET /sources/one': route('read', source, async ({ auth, sources }, place, form) => {
    const page = await sources.one(inside(place), form.id);
    const names = await auth.trail.names(
      place,
      page.shapes.map((s) => s.person),
    );
    return { ...page, shapes: page.shapes.map((s) => ({ ...s, person: names[s.person] ?? 'No longer known' })) };
  }),
  'POST /sources': route(
    'build',
    z.union([z.strictObject({ upload: text, ...chosen }), z.strictObject({ connection: text, ...chosen })]),
    ({ sources }, place, form) => sources.add(inside(place), form),
  ),
  'POST /sources/replace': route(
    'build',
    z.strictObject({ id: text, upload: text }),
    async ({ sources }, place, form) => {
      await sources.replace(inside(place), form);
      return { started: true };
    },
  ),
  'POST /sources/sync': route('build', source, async ({ sources }, place, form) => {
    await sources.sync(inside(place), form.id);
    return { started: true };
  }),
  'POST /sources/schedule': route(
    'build',
    z.strictObject({ id: text, every: z.enum(['hour', 'day', 'week', 'hand']) }),
    async ({ sources }, place, form) => {
      await sources.schedule(inside(place), form);
      return { saved: true };
    },
  ),
  'POST /sources/settle': route(
    'build',
    z.strictObject({
      id: text,
      change: text,
      tables: z
        .array(
          z.strictObject({
            id: text,
            missing: z.array(z.strictObject({ name: text, now: text.nullable() })).max(200),
            retyped: z.array(z.strictObject({ name: text, read: z.enum(['as-now', 'as-before']) })).max(200),
            add: z.array(text).max(200),
          }),
        )
        .min(1)
        .max(200),
    }),
    async ({ sources }, place, form) => {
      await sources.settle(inside(place), form);
      return { started: true };
    },
  ),
  'POST /sources/include': route(
    'build',
    z.strictObject({ id: text, table: text, columns: z.array(text).min(1).max(200) }),
    async ({ sources }, place, form) => {
      await sources.include(inside(place), form);
      return { saved: true };
    },
  ),
  'POST /sources/partly': route(
    'build',
    z.strictObject({ id: text, table: text }),
    async ({ sources }, place, form) => {
      await sources.partly(inside(place), form);
      return { started: true };
    },
  ),
  'POST /sources/reconnect': route(
    'build',
    z.strictObject({ id: text, connection: text }),
    async ({ sources }, place, form) => {
      await sources.reconnect(inside(place), form);
      return { started: true };
    },
  ),
  'POST /sources/rename': route('build', z.strictObject({ id: text, name: text }), async ({ sources }, place, form) => {
    await sources.rename(inside(place), form);
    return { renamed: true };
  }),
  'POST /sources/remove': route('build', source, async ({ sources }, place, form) => {
    await sources.remove(inside(place), form.id);
    return { removed: true };
  }),
  'GET /connections': route('build', z.strictObject({ source: text.optional() }), ({ connections }, place, form) =>
    connections.about(inside(place), form.source),
  ),
  'POST /connections': route(
    'build',
    z.strictObject({
      kind: z.enum(SIGN_INS),
      host: text,
      port: z.number(),
      database: text,
      user: z.string().max(1000),
      password: z.string().max(2000),
      authority: z.string().max(30_000),
      // For files in a bucket
      region: text.optional(),
      folder: z.string().max(1000).optional(),
    }),
    ({ connections }, place, form) => connections.start(inside(place), form),
  ),
  'POST /connections/link': route(
    'build',
    z.strictObject({ link: z.string().max(10_000) }),
    ({ connections }, place, form) => connections.link(inside(place), form),
  ),
  'POST /connections/again': route(
    'build',
    z.strictObject({ id: text, choices: FileChoices }),
    async ({ connections }, place, form) => {
      await connections.again(inside(place), form.id, form.choices);
      return { started: true };
    },
  ),
  'POST /connections/approve': route(
    'build',
    z.strictObject({ kind: z.enum(APPROVED_KINDS) }),
    ({ approvals }, place, form) => approvals.begin(inside(place), form.kind),
  ),
  'POST /connections/approved': route(
    'build',
    z.strictObject({ code: z.string().min(1).max(2000), state: text, company: z.string().max(10_000).optional() }),
    ({ approvals }, place, form) => approvals.finish(inside(place), form),
  ),
  'GET /connections/one': route('build', source, ({ connections }, place, form) =>
    connections.state(inside(place), form.id),
  ),
  'POST /connections/drop': route('build', source, async ({ connections }, place, form) => {
    await connections.drop(inside(place), form.id);
    return { dropped: true };
  }),
  'POST /uploads': route(
    'build',
    z.strictObject({
      name: text,
      size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      modified: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
    ({ uploads }, place, form) => uploads.start(inside(place), form),
  ),
  'GET /uploads/one': route('build', source, ({ uploads }, place, form) => uploads.state(inside(place), form.id)),
  'POST /uploads/finish': route('build', source, async ({ uploads }, place, form) => {
    await uploads.finish(inside(place), form.id);
    return { finished: true };
  }),
  'POST /uploads/look': route(
    'build',
    z.strictObject({ id: text, choices: FileChoices }),
    async ({ uploads }, place, form) => {
      await uploads.again(inside(place), form.id, form.choices);
      return { looking: true };
    },
  ),
  'POST /uploads/drop': route('build', source, async ({ uploads }, place, form) => {
    await uploads.drop(inside(place), form.id);
    return { dropped: true };
  }),
};
/** For other systems (FR-125 to FR-127). A new key is asked for only by somebody who has just proved who they are (FR-18). */
const keys: Record<string, Route<unknown>> = {
  'GET /keys': route('keys', nothing, async ({ auth, keys }, place) => {
    const all = await keys.list(inside(place));
    const names = await auth.trail.names(
      place,
      all.keys.map((k) => k.person),
    );
    return { keys: all.keys.map((k) => ({ ...k, person: names[k.person] ?? 'No longer known' })) };
  }),
  'POST /keys': route(
    'keys',
    z.strictObject({
      name: text,
      can: z.array(z.enum(Object.keys(KEY_PERMISSIONS) as [KeyPermission])).max(10),
      days: z.literal(KEY_DAYS),
      addresses: z.array(z.string().max(100)).max(200),
    }),
    ({ auth, keys }, place, form) => {
      auth.recentlyProved(place.session);
      return keys.make(inside(place), form);
    },
  ),
  'POST /keys/replace': route('keys', id, ({ auth, keys }, place, form) => {
    auth.recentlyProved(place.session);
    return keys.replace(inside(place), form.id);
  }),
  'POST /keys/revoke': route('keys', id, async ({ keys }, place, form) => {
    await keys.revoke(inside(place), form.id);
    return { revoked: true };
  }),
};
/** Other systems that are told when something happens (FR-128, FR-129). */
const webhooks: Record<string, Route<unknown>> = {
  'GET /webhooks': route('keys', nothing, ({ webhooks }, place) => webhooks.list(inside(place))),
  'GET /webhooks/calls/one': route('keys', id, ({ webhooks }, place, form) => webhooks.calls(inside(place), form.id)),
  'POST /webhooks': route(
    'keys',
    z.strictObject({
      url: z.string().max(3000),
      events: z.array(z.enum(Object.keys(WEBHOOK_EVENTS) as [WebhookEvent])).max(20),
    }),
    async ({ auth, webhooks }, place, form) => {
      auth.recentlyProved(place.session);
      mayReach(place);
      return webhooks.add(inside(place), form);
    },
  ),
  'POST /webhooks/test': route('keys', id, async ({ webhooks }, place, form) => {
    mayReach(place);
    return webhooks.test(inside(place), form.id);
  }),
  'POST /webhooks/pause': route('keys', id, async ({ webhooks }, place, form) => {
    await webhooks.pause(inside(place), form.id);
    return { paused: true };
  }),
  'POST /webhooks/resume': route('keys', id, async ({ webhooks }, place, form) => {
    await webhooks.resume(inside(place), form.id);
    return { resumed: true };
  }),
  'POST /webhooks/remove': route('keys', id, async ({ webhooks }, place, form) => {
    await webhooks.remove(inside(place), form.id);
    return { removed: true };
  }),
};
/** What somebody is told in a workspace (T9.5). Only ever about their own, so everybody may ask. */
const notifications: Record<string, Route<unknown>> = {
  'GET /notifications': route('read', nothing, async ({ auth, notifications }, place) => {
    const { notes, unread } = await notifications.list(inside(place), place.role);
    const named = await known(
      auth,
      place,
      notes.map((n) => n.person),
    );
    return { notes: notes.map(named), unread };
  }),
  'POST /notifications/read': route(
    'read',
    z.strictObject({ ids: z.array(text).max(50) }),
    async ({ notifications }, place, form) => {
      await notifications.read(inside(place), form.ids);
      return done;
    },
  ),
};
/** Deleting this workspace, or outside one the whole organisation (FR-157). */
const closing: Record<string, Route<unknown>> = {
  'POST /delete': route('destroy', z.strictObject({ name: text }), async ({ auth }, place, form) => {
    await auth.closing.ask(place, form);
    return { asked: true };
  }),
  'POST /delete/cancel': route('destroy', nothing, async ({ auth }, place) => {
    await auth.closing.cancel(place);
    return { cancelled: true };
  }),
};
const inWorkspace = (routes: Record<string, Route<unknown>>) =>
  Object.fromEntries(Object.entries(routes).map(([name, r]) => [name.replace(' ', ' /workspaces/:workspace'), r]));

/** Everything under `/api/organisations/:org`. A test calls each of these as every role and compares it with the matrix. */
export const ROUTES: Record<string, Route<unknown>> = {
  'GET /team': route('read', nothing, ({ auth }, place) => auth.organisations.team(place)),
  'POST /leave': route('read', nothing, async ({ auth }, place) => {
    await auth.organisations.leave(place);
    return { left: true };
  }),
  'POST /workspaces': route('workspace', z.strictObject({ name: text, about: text }), ({ auth }, place, form) =>
    auth.organisations.addWorkspace(place, form),
  ),
  'POST /invitations': route(
    'team',
    z.strictObject({ name: text, email: text, role: z.enum(ROLES) }),
    async ({ auth }, place, form) => {
      await auth.organisations.invite(place, form);
      return { invited: true };
    },
  ),
  'POST /invitations/again': route('team', id, async ({ auth }, place, form) => {
    await auth.organisations.inviteAgain(place, form.id);
    return { invited: true };
  }),
  'POST /invitations/withdraw': route('team', id, async ({ auth }, place, form) => {
    await auth.organisations.withdraw(place, form.id);
    return { withdrawn: true };
  }),
  'POST /members/role': route(
    'team',
    z.strictObject({ id: text, role: z.enum(ROLES) }),
    async ({ auth }, place, form) => {
      await auth.organisations.setRole(place, form.id, form.role);
      return { changed: true };
    },
  ),
  'POST /members/remove': route('team', id, async ({ auth }, place, form) => {
    await auth.organisations.remove(place, form.id);
    return { removed: true };
  }),
  'GET /emails': route('read', nothing, ({ notifications }, place) => notifications.choices(place.tenant, place.role)),
  'POST /emails': route(
    'read',
    z.strictObject({ group: z.enum(Object.keys(MAIL_GROUPS) as [MailGroup]), on: z.boolean() }),
    async ({ notifications }, place, form) => {
      await notifications.choose(place.tenant, form);
      return done;
    },
  ),
  'GET /installation': route('installation', nothing, ({ installation }, { tenant }) => installation.page(tenant)),
  'GET /came-back': route('installation', nothing, ({ auth }, place) => auth.cameBack.list(place)),
  'POST /came-back/apply': route('installation', nothing, ({ auth }, place) => auth.cameBack.apply(place)),
  'POST /came-back/decide': route(
    'installation',
    z.strictObject({ kind: z.enum(['member', 'key', 'token', 'erasure', 'notes']), id: text, back: z.boolean() }),
    async ({ auth }, place, form) => {
      await auth.cameBack.decide(place, form);
      return done;
    },
  ),
  ...closing,
  ...inWorkspace(closing),
  ...signOn,
  ...directory,
  ...trail,
  ...inWorkspace(trail),
  ...inWorkspace(sources),
  ...inWorkspace(keys),
  ...inWorkspace(maps),
  ...inWorkspace(webhooks),
  ...inWorkspace(hubspot),
  ...inWorkspace(questions),
  ...inWorkspace(recipes),
  ...inWorkspace(models),
  ...inWorkspace(scores),
  ...inWorkspace(health),
  ...inWorkspace(digest),
  ...inWorkspace(actions),
  ...inWorkspace(watching),
  ...inWorkspace(outside),
  ...inWorkspace(privacy),
  ...inWorkspace(reports),
  ...inWorkspace(notifications),
};

/**
 * What can still be changed in a workspace or an organisation that is being deleted: cancelling it, taking away somebody's
 * way in, the trail, and what is only about the person who asks. Reading is never stopped. A new route is closed until it
 * is added here.
 */
export const WHILE_CLOSED = new Set([
  ...[...Object.keys(closing), ...Object.keys(inWorkspace(closing))],
  ...[...Object.keys(trail), ...Object.keys(inWorkspace(trail))].filter((name) => name.startsWith('POST')),
  'POST /leave',
  'POST /came-back/apply',
  'POST /came-back/decide',
  'POST /emails',
  'POST /invitations/withdraw',
  'POST /members/role',
  'POST /members/remove',
  'POST /directory/tokens/remove',
  'POST /workspaces/:workspace/keys/revoke',
  // Each of these is a file that somebody takes with them
  'POST /workspaces/:workspace/health/copy',
  'POST /workspaces/:workspace/privacy/download',
  'POST /workspaces/:workspace/reports/download',
  'POST /workspaces/:workspace/runs/copy',
  'POST /workspaces/:workspace/score/files/copy',
  'POST /workspaces/:workspace/notifications/read',
]);

/**
 * All that an Owner can open after ChurnGrid went back to a backup, until the worker has compared that with what happened
 * since. Somebody who was removed after the backup can be an Owner again for that long, and whoever was erased since is
 * back in the records. So nothing may be here that changes or copies something, or that shows somebody's data. A new route
 * is closed until it is added here.
 */
export const WHILE_COMPARING = new Set(['GET /installation']);
