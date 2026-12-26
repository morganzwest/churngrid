import type { Auth, Place } from '@churngrid/auth';
import { AUDIT_GROUPS, type AuditGroup, type Permission, ROLES } from '@churngrid/contract';
import { z } from 'zod';

const text = z.string().max(400);
const nothing = z.strictObject({});
const id = z.strictObject({ id: text });

interface Route<T> {
  /** From the matrix in the plan (5.2). Checked before anything is read (SEC-16). */
  needs: Permission;
  form: z.ZodType<T>;
  /** Whatever it gives is sent as JSON, except a response of its own. */
  run: (auth: Auth, place: Place, form: T) => Promise<object>;
}
const route = <T>(needs: Permission, form: z.ZodType<T>, run: Route<T>['run']) =>
  // Each form is checked by its own route, so the list as a whole does not need to know its type
  ({ needs, form, run }) as unknown as Route<unknown>;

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
    (auth, place, form) => auth.trail.read(place, form),
  ),
  'GET /audit/people': route('audit', nothing, (auth, place) => auth.trail.people(place)),
  'POST /audit/check': route('audit', nothing, (auth, place) => auth.trail.check(place)),
  'POST /audit/copy': route(
    'audit',
    z.strictObject(filter),
    async (auth, place, form) =>
      new Response(await auth.trail.copy(place, form), { headers: { 'content-type': 'application/x-ndjson' } }),
  ),
};
const inWorkspace = (routes: Record<string, Route<unknown>>) =>
  Object.fromEntries(Object.entries(routes).map(([name, r]) => [name.replace(' ', ' /workspaces/:workspace'), r]));

/** Everything under `/api/organisations/:org`. A test calls each of these as every role and compares it with the matrix. */
export const ROUTES: Record<string, Route<unknown>> = {
  'GET /team': route('read', nothing, (auth, place) => auth.organisations.team(place)),
  'POST /leave': route('read', nothing, async (auth, place) => {
    await auth.organisations.leave(place);
    return { left: true };
  }),
  'POST /workspaces': route('workspace', z.strictObject({ name: text, about: text }), (auth, place, form) =>
    auth.organisations.addWorkspace(place, form),
  ),
  'POST /invitations': route(
    'team',
    z.strictObject({ name: text, email: text, role: z.enum(ROLES) }),
    async (auth, place, form) => {
      await auth.organisations.invite(place, form);
      return { invited: true };
    },
  ),
  'POST /invitations/again': route('team', id, async (auth, place, form) => {
    await auth.organisations.inviteAgain(place, form.id);
    return { invited: true };
  }),
  'POST /invitations/withdraw': route('team', id, async (auth, place, form) => {
    await auth.organisations.withdraw(place, form.id);
    return { withdrawn: true };
  }),
  'POST /members/role': route('team', z.strictObject({ id: text, role: z.enum(ROLES) }), async (auth, place, form) => {
    await auth.organisations.setRole(place, form.id, form.role);
    return { changed: true };
  }),
  'POST /members/remove': route('team', id, async (auth, place, form) => {
    await auth.organisations.remove(place, form.id);
    return { removed: true };
  }),
  ...trail,
  ...inWorkspace(trail),
};
