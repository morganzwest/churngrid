import type { Db, Tenant } from '@churngrid/db';
import type { Inside } from '@churngrid/egress';
import type { Store } from '@churngrid/storage';
import type { TokenMaker } from '@churngrid/tokens';
import type { Vault } from '@churngrid/vault';
import type { Roles } from './roles.ts';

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
}

export type Workspace = Required<Tenant>;
