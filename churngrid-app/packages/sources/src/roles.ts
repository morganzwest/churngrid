import { type ConnectProblem, newId } from '@churngrid/contract';
import { type Behalf, EgressError, type Outside } from '@churngrid/egress';
import { type AwsCredentials, signAws } from '@churngrid/vault';

const HOUR = 3600;
/** As long as Amazon lets a policy be that comes with a request. */
const LONGEST_POLICY = 2048;
/** What a loan may be used for at most, whatever the role may do. */
function atMost(region: string, bucket: string, folder: string): string {
  const files = `arn:aws:s3:::${bucket}`;
  // These mean something in a policy
  const inside = `${folder.replace(/[*?$]/g, (c) => `\${${c}}`)}*`;
  const only = folder ? { Condition: { StringLike: { 's3:prefix': inside } } } : {};
  const policy = {
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: 's3:ListBucket', Resource: files, ...only },
      { Effect: 'Allow', Action: 's3:GetObject', Resource: `${files}/${inside}` },
      // For files that are encrypted with a key of the customer's own, and only while Amazon's storage opens them
      {
        Effect: 'Allow',
        Action: 'kms:Decrypt',
        Resource: '*',
        Condition: { StringEquals: { 'kms:ViaService': `s3.${region}.amazonaws.com` } },
      },
    ],
  };
  // It may only hold the simplest letters, and a folder may have any
  return JSON.stringify(policy).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** A connection that failed before the reader was asked. */
export class CannotConnect extends Error {
  readonly failed: ConnectProblem;
  constructor(failed: ConnectProblem) {
    super(`No connection: ${failed}`);
    this.failed = failed;
  }
}

export interface Borrowed {
  role: string;
  region: string;
  bucket: string;
  folder: string;
}

/**
 * Borrows a read-only role in a customer's own account at Amazon, for an hour at a time, so that there is no key of
 * theirs to keep. The role trusts this installation, and only together with an external ID that belongs to one
 * organisation. Otherwise another customer could name the role and be given its files.
 */
export class Roles {
  /** What a role has to trust. */
  readonly arn: string;
  readonly #credentials: AwsCredentials;
  readonly #outside: Pick<Outside, 'send'>;
  constructor(o: { arn: string; credentials: AwsCredentials; outside: Pick<Outside, 'send'> }) {
    this.arn = o.arn;
    this.#credentials = o.credentials;
    this.#outside = o.outside;
  }

  async borrow(behalf: Behalf, asked: Borrowed, externalId: string) {
    const said = await this.#ask(behalf, asked, externalId);
    const [user, password, session] = ['AccessKeyId', 'SecretAccessKey', 'SessionToken'].map(
      (name) => said.body.match(new RegExp(`<${name}>([^<]+)</`))?.[1],
    );
    if (said.status === 200 && user && password && session) return { user, password, session };
    const code = said.body.match(/<Code>(\w+)<\/Code>/)?.[1] ?? '';
    if (['InvalidClientTokenId', 'SignatureDoesNotMatch', 'ExpiredToken'].includes(code))
      throw new Error('Amazon refused the identity of this installation');
    const soon = said.status < 400 || said.status >= 429 || /^Throttling|^RequestExpired$/.test(code);
    throw new CannotConnect(soon ? 'no-answer' : 'sign-in-refused');
  }

  /** Whether the role would let anybody in who has ChurnGrid ask: with no external ID, or with any at all. */
  async open(behalf: Behalf, asked: Borrowed): Promise<boolean> {
    for (const id of [undefined, newId('organisation')]) {
      const { status } = await this.#ask(behalf, asked, id);
      if (status === 200) return true;
      // Only a clear no is one. Nobody looks again later
      if (status !== 403) throw new CannotConnect('no-answer');
    }
    return false;
  }

  async #ask(behalf: Behalf, { role, region, bucket, folder }: Borrowed, externalId?: string) {
    const policy = atMost(region, bucket, folder);
    const body = new URLSearchParams({
      Action: 'AssumeRole',
      Version: '2011-06-15',
      RoleArn: role,
      RoleSessionName: 'churngrid',
      DurationSeconds: String(HOUR),
      Policy: policy.length > LONGEST_POLICY ? atMost(region, bucket, '') : policy,
      ...(externalId === undefined ? {} : { ExternalId: externalId }),
    }).toString();
    const url = new URL(`https://sts.${region}.amazonaws.com/`);
    const headers = await signAws({
      url,
      region,
      service: 'sts',
      credentials: this.#credentials,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    try {
      return await this.#outside.send(behalf, { url: url.href, headers, body }, 64 * 1024);
    } catch (error) {
      if (!(error instanceof EgressError) || error.problem === 'guard-unreachable') throw error;
      throw new CannotConnect(error.problem === 'name-not-found' ? 'name-not-found' : 'no-answer');
    }
  }
}
