import type { SignOnFault } from '@churngrid/contract';

/** What a provider says about somebody, once everything about its answer was right. */
export interface Vouched {
  /** Exactly one, or the answer is refused. */
  emails: string[];
  /** Empty if it gave none. */
  name: string;
  /** The domain of the company that the account belongs to, if the provider also gives accounts to anybody. */
  company?: string;
  /** When they really signed in there, if it says so. */
  signedInAt: Date | undefined;
  /** When the provider wants them signed out, if it says so. */
  endsAt?: Date | undefined;
}
export class SignOnRefused extends Error {
  override readonly name = 'SignOnRefused';
  readonly fault: SignOnFault;
  constructor(fault: SignOnFault) {
    super(`Sign-on refused: ${fault}`);
    this.fault = fault;
  }
}
