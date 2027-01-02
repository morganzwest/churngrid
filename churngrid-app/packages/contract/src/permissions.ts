/** The matrix in section 5.2 of the plan. The console, the API, the HubSpot app and the tests all read this. */
export const ROLES = ['owner', 'admin', 'analyst', 'manager', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** What somebody can be given when they sign on for the first time. Never Admin or Owner (FR-24). */
export const FIRST_ROLES = ['analyst', 'manager', 'viewer'] as const satisfies readonly Role[];

export const ROLE_NAMES: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  analyst: 'Analyst',
  manager: 'Account manager',
  viewer: 'Viewer',
};

const everyone = ROLES;
const workers = ['owner', 'admin', 'analyst', 'manager'] as const;
const builders = ['owner', 'admin', 'analyst'] as const;
const admins = ['owner', 'admin'] as const;

export const PERMISSIONS = {
  read: { allows: 'Read records, scores, versions and history', roles: everyone },
  act: { allows: 'Score one record and work on actions', roles: workers },
  build: {
    allows: 'Sources, data map, recipe, training, scoring a file and making a report',
    roles: builders,
  },
  promote: { allows: 'Put a version live, go back to an earlier one, score everyone', roles: builders },
  config: {
    allows: 'Questions, risk bands, retraining, how long things are kept, and who gets the digest and the report',
    roles: admins,
  },
  keys: { allows: 'API keys, webhooks and connections', roles: admins },
  team: { allows: 'Team, roles, company sign-on and SCIM', roles: admins },
  audit: { allows: 'Read and export the audit trail', roles: builders },
  privacy: { allows: 'Export and erase a person or a record', roles: admins },
  workspace: { allows: 'Create workspaces', roles: admins },
  destroy: { allows: 'Delete a workspace, a question or the organisation', roles: ['owner'] },
  installation: {
    allows: 'See how the installation is doing, and decide what a restore brought back',
    roles: ['owner'],
  },
} as const satisfies Record<string, { allows: string; roles: readonly Role[] }>;
export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission].roles as readonly Role[]).includes(role);

/** For the line beside a control that is switched off: "Owners and Admins can do this." */
export function whoCan(permission: Permission): string {
  const names = PERMISSIONS[permission].roles.map((role) => `${ROLE_NAMES[role]}s`);
  const last = names.at(-1);
  return `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${last}` : last} can do this.`;
}
