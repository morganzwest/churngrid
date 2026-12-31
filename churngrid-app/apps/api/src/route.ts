import type { Actions } from '@churngrid/actions';
import type { Auth, Place } from '@churngrid/auth';
import { Fault, type Permission } from '@churngrid/contract';
import type { Digests } from '@churngrid/digest';
import type { Enrich } from '@churngrid/enrich';
import type { Health } from '@churngrid/health';
import type { Evaluations, HubSpot } from '@churngrid/hubspot';
import type { Keys } from '@churngrid/keys';
import type { Maps, Records } from '@churngrid/maps';
import type { GoingLive, History, Models } from '@churngrid/models';
import type { Notifications } from '@churngrid/notifications';
import type { Privacy } from '@churngrid/privacy';
import type { Recipes } from '@churngrid/recipes';
import type { Reports } from '@churngrid/reports';
import type { Batches, Comparing, Lists, Scores, SingleScores } from '@churngrid/scores';
import type { Questions } from '@churngrid/settings';
import type { Approvals, Connections, Sources, Uploads } from '@churngrid/sources';
import type { Watching } from '@churngrid/watching';
import type { Webhooks } from '@churngrid/webhooks';
import { z } from 'zod';
import { PerMinute } from './answers.ts';
import type { Installation } from './installation.ts';

/** What the routes are made of. */
export interface Services {
  approvals: Approvals;
  actions: Actions;
  auth: Auth;
  batches: Batches;
  connections: Connections;
  digests: Digests;
  enrich: Enrich;
  health: Health;
  hubspot: HubSpot;
  evaluations: Evaluations;
  keys: Keys;
  lists: Lists;
  records: Records;
  maps: Maps;
  goingLive: GoingLive;
  history: History;
  installation: Installation;
  comparing: Comparing;
  models: Models;
  notifications: Notifications;
  privacy: Privacy;
  questions: Questions;
  reports: Reports;
  recipes: Recipes;
  scores: Scores;
  single: SingleScores;
  sources: Sources;
  uploads: Uploads;
  watching: Watching;
  webhooks: Webhooks;
}

export const text = z.string().max(400);
export const nothing = z.strictObject({});
/** When the draft that the person saw was changed last, for whatever saves or replaces the whole of it. */
export const seen = {
  seen: z.iso
    .datetime()
    .nullable()
    .transform((at) => (at === null ? null : new Date(at))),
};
/** People are kept by their ID, and shown by their name. */
export async function known(auth: Auth, place: Place, ids: (string | undefined)[]) {
  const names = await auth.trail.names(place, [...new Set(ids.filter((id) => id !== undefined))]);
  return <T extends { person: string }>(what: T): T => ({
    ...what,
    person: names[what.person] ?? (what.person === 'system' ? 'ChurnGrid' : 'No longer known'),
  });
}

export interface Route<T> {
  /** From the matrix in the plan (5.2). Checked before anything is read (SEC-16). */
  needs: Permission;
  form: z.ZodType<T>;
  /** Whatever it gives is sent as JSON, except a response of its own. */
  run: (services: Services, place: Place, form: T) => Promise<object>;
}
export const route = <T>(needs: Permission, form: z.ZodType<T>, run: Route<T>['run']) =>
  // Each form is checked by its own route, so the list as a whole does not need to know its type
  ({ needs, form, run }) as unknown as Route<unknown>;

const reaches = new PerMinute(20);
/** For whatever calls another system at once. An organisation can do that only so often. */
export const mayReach = ({ tenant }: Place) => {
  const wait = reaches.over(tenant.orgId);
  if (wait)
    throw new Fault(
      'too-many-requests',
      `Other systems were called many times just now. Wait ${wait} seconds and try again.`,
      { wait },
    );
};

/** Whose workspace it is. The route has opened one, so there is one. */
export const inside = ({ tenant }: Place) => {
  const { workspaceId } = tenant;
  if (workspaceId === undefined) throw new Error('This belongs to a workspace');
  return { ...tenant, workspaceId };
};
