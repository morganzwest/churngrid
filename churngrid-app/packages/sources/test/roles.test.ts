import { type Answer, EgressError } from '@churngrid/egress';
import { expect, it } from 'vitest';
import { CannotConnect, Roles } from '../src/roles.ts';

const LENT =
  '<AssumeRoleResponse><Credentials><AccessKeyId>ASIAMADEUP</AccessKeyId><SecretAccessKey>s/e+c=</SecretAccessKey><SessionToken>made+up/token==</SessionToken></Credentials></AssumeRoleResponse>';
const asked = { role: 'arn:aws:iam::000000000000:role/read', region: 'eu-west-2', bucket: 'exports', folder: 'Büro/' };
const behalf = { org: 'org_1', job: 'job_1' };
const lender = (answer: () => Partial<Answer>) => {
  const sent: { url: string; headers?: Record<string, string>; body: URLSearchParams }[] = [];
  const outside = {
    send: async (_: unknown, { body, ...rest }: { url: string; body?: string | Uint8Array }) => {
      sent.push({ ...rest, body: new URLSearchParams(String(body)) });
      return { status: 200, headers: {}, body: LENT, bytes: Buffer.alloc(0), ...answer() };
    },
  };
  const credentials = { accessKeyId: 'AKIAMADEUP', secretAccessKey: 'our-own-secret' };
  return { sent, roles: new Roles({ arn: 'arn:aws:iam::111111111111:user/churngrid', credentials, outside }) };
};
const error = (code: string, status = 403) =>
  lender(() => ({ status, body: `<ErrorResponse><Error><Code>${code}</Code></Error></ErrorResponse>` })).roles;

it('borrows a role for an hour, with an external ID, and for one folder only', async () => {
  const { roles, sent } = lender(() => ({}));
  expect(await roles.borrow(behalf, asked, 'org_1')).toEqual({
    user: 'ASIAMADEUP',
    password: 's/e+c=',
    session: 'made+up/token==',
  });
  const [{ url, headers, body } = { url: '', body: new URLSearchParams() }] = sent;
  expect(url).toBe('https://sts.eu-west-2.amazonaws.com/');
  expect(headers?.authorization).toMatch(
    /^AWS4-HMAC-SHA256 Credential=AKIAMADEUP\/\d{8}\/eu-west-2\/sts\/aws4_request/,
  );
  expect(JSON.stringify(sent)).not.toContain('our-own-secret');
  expect(Object.fromEntries(body)).toMatchObject({ RoleArn: asked.role, ExternalId: 'org_1', DurationSeconds: '3600' });
  // Amazon takes no other letters here
  expect(body.get('Policy')).toMatch(/^[ -~]+$/);
  expect(JSON.parse(body.get('Policy') ?? '').Statement).toEqual([
    {
      Effect: 'Allow',
      Action: 's3:ListBucket',
      Resource: 'arn:aws:s3:::exports',
      Condition: { StringLike: { 's3:prefix': 'Büro/*' } },
    },
    { Effect: 'Allow', Action: 's3:GetObject', Resource: 'arn:aws:s3:::exports/Büro/*' },
    {
      Effect: 'Allow',
      Action: 'kms:Decrypt',
      Resource: '*',
      Condition: { StringEquals: { 'kms:ViaService': 's3.eu-west-2.amazonaws.com' } },
    },
  ]);
});

it('asks for the whole bucket when the name of the folder is too long for a policy, or for none', async () => {
  for (const folder of ['é'.repeat(400), '']) {
    const { roles, sent } = lender(() => ({}));
    await roles.borrow(behalf, { ...asked, folder }, 'org_1');
    const { Statement } = JSON.parse(sent[0]?.body.get('Policy') ?? '');
    expect(Statement[0]).toEqual({ Effect: 'Allow', Action: 's3:ListBucket', Resource: 'arn:aws:s3:::exports' });
    expect(Statement[1].Resource).toBe('arn:aws:s3:::exports/*');
  }
});

it('takes a star in the name of a folder for a star', async () => {
  const { roles, sent } = lender(() => ({}));
  await roles.borrow(behalf, { ...asked, folder: 'a*$/' }, 'org_1');
  expect(sent[0]?.body.get('Policy')).toContain('exports/a$' + '{*}$' + '{$}/*');
});

it('finds a role that is open to anybody', async () => {
  // One that asks for no ID, and one that asks for any
  for (const lets of [(id: string | null) => id === null, (id: string | null) => id !== null, () => true]) {
    const { roles, sent } = lender(() => (lets(sent.at(-1)?.body.get('ExternalId') ?? null) ? {} : { status: 403 }));
    expect(await roles.open(behalf, asked)).toBe(true);
    expect(sent.every((one) => one.body.get('ExternalId') !== 'org_1')).toBe(true);
  }
  expect(await error('AccessDenied').open(behalf, asked)).toBe(false);
  // Without a clear answer nobody can say
  for (const status of [429, 500, 503])
    await expect(error('Throttling', status).open(behalf, asked)).rejects.toMatchObject({ failed: 'no-answer' });
});

it('tells a role that says no from trouble on the way and from trouble of our own', async () => {
  const failed = (roles: Roles) => roles.borrow(behalf, asked, 'org_1').catch((e) => e.failed ?? e.message);
  expect(await failed(error('AccessDenied'))).toBe('sign-in-refused');
  expect(await failed(error('RegionDisabledException'))).toBe('sign-in-refused');
  expect(await failed(error('Throttling', 429))).toBe('no-answer');
  // Amazon says these with the number that otherwise means a mistake of ours
  for (const code of ['Throttling', 'ThrottlingException', 'RequestExpired'])
    expect(await failed(error(code, 400))).toBe('no-answer');
  expect(await failed(error('InternalFailure', 500))).toBe('no-answer');
  expect(await failed(lender(() => ({ body: '<html>Welcome</html>' })).roles)).toBe('no-answer');
  expect(await failed(error('InvalidClientTokenId'))).toBe('Amazon refused the identity of this installation');
  const lost = (problem: EgressError['problem']) =>
    lender(() => {
      throw new EgressError(problem);
    }).roles;
  expect(await failed(lost('name-not-found'))).toBe('name-not-found');
  expect(await failed(lost('timed-out'))).toBe('no-answer');
  await expect(lost('guard-unreachable').borrow(behalf, asked, 'org_1')).rejects.not.toBeInstanceOf(CannotConnect);
});
