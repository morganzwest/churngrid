import { z } from 'zod';

/** Every kind of audit entry, from section 10.3 of the plan. A new kind is added here first. */
export const AUDIT_TYPES = [
  'signin.ok',
  'signin.failed',
  'password.changed',
  'mfa.enrolled',
  'mfa.changed',
  'mfa.codes',
  'passkey.added',
  'passkey.removed',
  'session.ended',
  'security.changed',
  'sso.changed',
  'scim.changed',
  'member.invited',
  'member.changed',
  'member.removed',
  'org.created',
  'org.changed',
  'org.deleted',
  'workspace.created',
  'workspace.changed',
  'workspace.deleted',
  'goal.created',
  'goal.changed',
  'goal.deleted',
  'bands.saved',
  'source.added',
  'source.changed',
  'source.refused',
  'source.synced',
  'source.failed',
  'source.approved',
  'source.removed',
  'map.saved',
  'map.names',
  'recipe.saved',
  'leak.removed',
  'jev.question',
  'connection.changed',
  'hubspot.changed',
  'model.started',
  'model.trained',
  'model.cancelled',
  'model.failed',
  'model.requested',
  'model.approved',
  'model.refused',
  'model.withdrawn',
  'model.live',
  'model.checked',
  'model.compared',
  'policy.saved',
  'scores.run',
  'scores.file',
  'scores.copied',
  'score.single',
  'record.viewed',
  'record.sent',
  'data.copied',
  'action.created',
  'action.changed',
  'action.done',
  'digest.on',
  'digest.off',
  'digest.changed',
  'digest.sent',
  'digest.missed',
  'digest.test',
  'digest.optout',
  'report.made',
  'report.changed',
  'report.downloaded',
  'key.created',
  'key.replaced',
  'key.revoked',
  'hook.changed',
  'privacy.retention',
  'privacy.exported',
  'privacy.erased',
  'privacy.let_in',
  'privacy.discarded',
  'audit.copied',
  'audit.checked',
  'access.denied',
] as const;
/** For the filter: what each kind of entry is about, by the first half of its name. */
export const AUDIT_GROUPS = {
  'Sign-in': ['signin', 'password', 'mfa', 'passkey', 'session'],
  People: ['member'],
  'Sign-on and SCIM': ['sso', 'scim'],
  Data: ['source', 'map', 'recipe', 'jev'],
  Models: ['model', 'leak'],
  Scores: ['scores', 'score'],
  Actions: ['action'],
  'Reports and emails': ['digest', 'report'],
  'Keys and webhooks': ['key', 'hook'],
  Connections: ['connection', 'hubspot'],
  Privacy: ['privacy', 'data'],
  'Records seen': ['record'],
  Settings: ['org', 'workspace', 'goal', 'bands', 'policy', 'security'],
  'Audit trail': ['audit'],
  Refused: ['access'],
} as const satisfies Record<string, readonly string[]>;
export type AuditGroup = keyof typeof AUDIT_GROUPS;
export const auditGroup = (type: string): AuditGroup | undefined =>
  (Object.keys(AUDIT_GROUPS) as AuditGroup[]).find((g) =>
    (AUDIT_GROUPS[g] as readonly string[]).includes(type.split('.')[0] ?? ''),
  );

export const AuditType = z.enum(AUDIT_TYPES).meta({ id: 'AuditType' });
export type AuditType = z.infer<typeof AuditType>;

export const Route = z.enum(['Console', 'API', 'HubSpot', 'SCIM', 'Schedule']).meta({ id: 'Route' });

export const Actor = z
  .strictObject({
    kind: z.enum(['person', 'key', 'system']),
    id: z.string().min(1).max(80),
    route: Route,
    address: z.string().max(60).nullable(),
  })
  .meta({ id: 'Actor' });
export type Actor = z.infer<typeof Actor>;

export const NewAuditEntry = z
  .strictObject({
    type: AuditType,
    text: z.string().min(1).max(500),
    goal: z.string().max(80).nullable().default(null),
    ref: z.string().max(200).nullable().default(null),
    detail: z.record(z.string(), z.json()).nullable().default(null),
  })
  .meta({ id: 'NewAuditEntry' });
export type NewAuditEntry = z.input<typeof NewAuditEntry>;
