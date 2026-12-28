import type { Auth, Place } from '@churngrid/auth';
import type { Permission } from '@churngrid/contract';
import type { Keys } from '@churngrid/keys';
import type { Maps } from '@churngrid/maps';
import type { Connections, Sources, Uploads } from '@churngrid/sources';
import type { Webhooks } from '@churngrid/webhooks';
import { z } from 'zod';

/** What the routes are made of. */
export interface Services {
  auth: Auth;
  connections: Connections;
  keys: Keys;
  maps: Maps;
  sources: Sources;
  uploads: Uploads;
  webhooks: Webhooks;
}

export const text = z.string().max(400);
export const nothing = z.strictObject({});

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

/** Whose workspace it is. The route has opened one, so there is one. */
export const inside = ({ tenant }: Place) => {
  const { workspaceId } = tenant;
  if (workspaceId === undefined) throw new Error('This belongs to a workspace');
  return { ...tenant, workspaceId };
};
