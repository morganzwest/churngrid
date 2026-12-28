import type { ConnectProblem } from '@churngrid/contract';
import type { Db, Tenant } from '@churngrid/db';
import type { Inside, Outside } from '@churngrid/egress';
import type { Store } from '@churngrid/storage';
import type { TokenMaker } from '@churngrid/tokens';
import type { Vault } from '@churngrid/vault';
import type { Approvals } from './approvals.ts';
import type { Roles } from './roles.ts';

/** The HubSpot account that a workspace is connected to. */
export interface HubSpotAccount {
  /** Whether this installation can connect to HubSpot at all. */
  readonly ready: boolean;
  account(tenant: Workspace): Promise<{ account: string; portal: number } | null>;
  /** What opens the account for the next 25 minutes, or why nothing does. */
  lend(tenant: Workspace, portal: number): Promise<{ access: string } | { failed: ConnectProblem }>;
}

/** What the work on sources is made of. */
export interface Parts {
  db: Db;
  store: Store;
  reader: Inside;
  tokens: TokenMaker;
  vault: Vault;
  /** Where the outbound guard is, for the reader to go through. */
  guard: string;
  /** For files at Amazon. An installation without an identity there asks for a key instead. */
  roles?: Roles | undefined;
  hubspot?: HubSpotAccount | undefined;
  /** For accounting systems and Google Sheets. */
  approvals?: Approvals | undefined;
  /** For links. */
  outside?: Pick<Outside, 'download'> | undefined;
}

export type Workspace = Required<Tenant>;
