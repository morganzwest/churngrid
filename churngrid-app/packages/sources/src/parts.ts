import type { Db, Tenant } from '@churngrid/db';
import type { Inside } from '@churngrid/egress';
import type { Store } from '@churngrid/storage';
import type { TokenMaker } from '@churngrid/tokens';

/** What the work on sources is made of. */
export interface Parts {
  db: Db;
  store: Store;
  reader: Inside;
  tokens: TokenMaker;
}

export type Workspace = Required<Tenant>;
