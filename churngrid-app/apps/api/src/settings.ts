import { existsSync, readFileSync } from 'node:fs';
import { Actions } from '@churngrid/actions';
import { Auth, breachedList } from '@churngrid/auth';
import { APPROVED_KINDS } from '@churngrid/contract';
import { connect } from '@churngrid/db';
import { Digests } from '@churngrid/digest';
import { Inside, isAddress, Outside } from '@churngrid/egress';
import { Enrich } from '@churngrid/enrich';
import { Health } from '@churngrid/health';
import { Evaluations, HubSpot } from '@churngrid/hubspot';
import { Keys } from '@churngrid/keys';
import { Mailer } from '@churngrid/mail';
import { Maps, Records } from '@churngrid/maps';
import { GoingLive, History, Models } from '@churngrid/models';
import { Notifications } from '@churngrid/notifications';
import { Privacy } from '@churngrid/privacy';
import { askOutside, queueUpdate, Recipes } from '@churngrid/recipes';
import { Reports } from '@churngrid/reports';
import { afterLive, Batches, Comparing, isErased, Lists, lastScore, Scores, SingleScores } from '@churngrid/scores';
import { Questions } from '@churngrid/settings';
import { Approvals, Connections, Copies, Roles, Sources, Uploads } from '@churngrid/sources';
import { bucketAnswers, connectStorage, LockedAnchors, NoteShelf, Store } from '@churngrid/storage';
import { TokenMaker } from '@churngrid/tokens';
import {
  AwsKms,
  AzureKeyVault,
  azureToken,
  GoogleKms,
  googleToken,
  type KeyProvider,
  LocalKey,
  type Send,
  Vault,
  VaultTransit,
} from '@churngrid/vault';
import { Watching } from '@churngrid/watching';
import { Webhooks } from '@churngrid/webhooks';
import { z } from 'zod';
import { Installation } from './installation.ts';

const secret = z.string().min(1);
/** What nobody may run an installation with: the password of a developer's machine, and whatever somebody could guess. */
export const guessable = (value: string) =>
  value.length < 16 ||
  new Set(value).size < 8 ||
  /local-development-only|change-?me|password|example|churngrid|postgres|qwerty|1234567/i.test(value);
const ownSecret = secret.refine((value) => !guessable(value));
const Identity = z.object({ arn: secret, accessKeyId: secret, secretAccessKey: secret });
const Apps = z.partialRecord(z.enum(APPROVED_KINDS), z.strictObject({ id: secret, secret }));
const json = <T>(shape: z.ZodType<T>) =>
  secret
    .transform((text, ctx) => {
      try {
        return shape.parse(JSON.parse(text));
      } catch {
        // Without its value, which is a secret
        ctx.addIssue('Not in the shape it should have');
        return z.NEVER;
      }
    })
    .optional();
/** Every setting of an installation. A secret may be given as a file instead, by adding _FILE to its name. */
const Settings = z
  .object({
    // Where people open ChurnGrid, such as https://churngrid.example
    CHURNGRID_ADDRESS: z.url({ protocol: /^https$|^http$/ }).refine((a) => {
      const { protocol, hostname } = new URL(a);
      return protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
    }),
    // Written into the image by `./churngrid`. Empty when somebody built it by hand
    CHURNGRID_RELEASE: z.string().max(60).default(''),
    CHURNGRID_PORT: z.coerce.number().int().min(1).max(65_535).default(8000),
    CHURNGRID_LISTEN: z.string().default('0.0.0.0'),
    CHURNGRID_MAIL: z.url({ protocol: /^smtps?$/ }).optional(),
    CHURNGRID_MAIL_FROM: z.string().default('ChurnGrid <no-reply@localhost>'),
    CHURNGRID_DATABASE_URL: secret.refine((url) => !guessable(decodeURIComponent(URL.parse(url)?.password ?? ''))),
    // The same database as `churngrid_privacy`, which may erase what the application itself cannot. For the worker only
    CHURNGRID_PRIVACY_URL: secret
      .refine((url) => !guessable(decodeURIComponent(URL.parse(url)?.password ?? '')))
      .optional(),
    CHURNGRID_TOKEN_PRIVATE_KEY: ownSecret,
    CHURNGRID_GUARD: z.url(),
    // The addresses that connections leave from, for the firewall of whoever has the database. Separated by commas
    CHURNGRID_OUTGOING: z
      .string()
      .default('')
      .transform((all) => all.split(',').flatMap((one) => one.trim() || []))
      .refine((all) => all.every((one) => isAddress(one))),
    CHURNGRID_ENGINE: z.url(),
    CHURNGRID_READER: z.url(),
    CHURNGRID_S3_ENDPOINT: z.url().optional(),
    CHURNGRID_S3_REGION: z.string().default('local'),
    CHURNGRID_S3_KEY_ID: secret,
    CHURNGRID_S3_SECRET: ownSecret,
    CHURNGRID_S3_FILES: z.string().default('churngrid-files'),
    CHURNGRID_S3_ANCHORS: z.string().default('churngrid-anchors'),
    CHURNGRID_S3_NOTES: z.string().default('churngrid-notes'),
    CHURNGRID_ANCHOR_DAYS: z.coerce.number().int().min(1).max(3650).default(400),
    CHURNGRID_KEYS: z.enum(['local', 'aws-kms', 'google-kms', 'azure-key-vault', 'vault-transit']).default('local'),
    CHURNGRID_KEY: secret,
    // JSON, in the shape each provider hands out. Not used for a local key
    CHURNGRID_KEY_ACCESS: secret.optional(),
    // JSON with `arn`, `accessKeyId` and `secretAccessKey`: who this installation is at Amazon, to borrow the roles that
    // customers give it for their files. It needs no rights of its own but `sts:AssumeRole`
    CHURNGRID_AWS_ACCESS: json(Identity),
    // JSON such as {"xero":{"id":"…","secret":"…"}}: the app that this installation has made at each accounting system,
    // and at Google for "sheets". Without one, nobody can connect that system
    CHURNGRID_BOOKS_APPS: json(Apps),
    // The key that wrapped older data, while it is being replaced. Local keys only
    CHURNGRID_EARLIER_KEY: secret.optional(),
    // The app at HubSpot, made from `hubspot-app/`. Without both, nobody can connect HubSpot
    CHURNGRID_HUBSPOT_ID: secret.optional(),
    CHURNGRID_HUBSPOT_SECRET: secret.optional(),
  })
  .refine((s) => s.CHURNGRID_KEYS !== 'local' || !guessable(s.CHURNGRID_KEY), { path: ['CHURNGRID_KEY'] })
  .refine((s) => !s.CHURNGRID_HUBSPOT_ID === !s.CHURNGRID_HUBSPOT_SECRET, { path: ['CHURNGRID_HUBSPOT_SECRET'] });
export type Settings = z.infer<typeof Settings>;

export function readSettings(env: Record<string, string | undefined> = process.env): Settings {
  // An empty value means the same as none, because Compose cannot leave one out
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  for (const name of Object.keys(Settings.shape)) {
    const file = env[`${name}_FILE`];
    if (given[name] === undefined && file && existsSync(file)) given[name] = readFileSync(file, 'utf8').trim();
  }
  const read = Settings.safeParse(given);
  // Names only. A value may be a secret
  if (!read.success)
    throw new Error(
      `ChurnGrid did not start. Missing, not valid or easy to guess in infra/.env: ${[...new Set(read.error.issues.map((i) => i.path.join('.')))].join(', ')}. docs/RUNNING.md says what each one is.`,
    );
  return read.data;
}

const local = (key: string) => new LocalKey(Buffer.from(key, 'base64'));
function keyProvider(s: Settings, send: Send): KeyProvider {
  if (s.CHURNGRID_KEYS === 'local') return local(s.CHURNGRID_KEY);
  if (!s.CHURNGRID_KEY_ACCESS) throw new Error('These settings are missing or not valid: CHURNGRID_KEY_ACCESS');
  const access = JSON.parse(s.CHURNGRID_KEY_ACCESS);
  const key = s.CHURNGRID_KEY;
  switch (s.CHURNGRID_KEYS) {
    case 'aws-kms':
      return new AwsKms({ keyArn: key, credentials: async () => access, send });
    case 'google-kms':
      return new GoogleKms({ key, token: googleToken(access, send), send });
    case 'azure-key-vault':
      return new AzureKeyVault({ key, token: azureToken(access, send), send });
    case 'vault-transit':
      return new VaultTransit({
        address: access.address,
        mount: access.mount,
        key,
        token: async () => access.token,
        send,
      });
  }
}

export const makeS3 = (s: Settings) =>
  connectStorage({
    region: s.CHURNGRID_S3_REGION,
    keyId: s.CHURNGRID_S3_KEY_ID,
    secret: s.CHURNGRID_S3_SECRET,
    ...(s.CHURNGRID_S3_ENDPOINT ? { endpoint: s.CHURNGRID_S3_ENDPOINT } : {}),
  });

/** Everything the API and the worker are made of. */
export function makeParts(s: Settings) {
  const db = connect(s.CHURNGRID_DATABASE_URL);
  const tokens = new TokenMaker(s.CHURNGRID_TOKEN_PRIVATE_KEY);
  const outside = new Outside({ guard: s.CHURNGRID_GUARD, tokens });
  // Whoever takes a webhook has ten seconds to answer, and works afterwards
  const hooksOutside = new Outside({ guard: s.CHURNGRID_GUARD, tokens, wait: 10_000 });
  // The installation's own key service is asked on nobody's behalf
  const provider = keyProvider(s, (request) => outside.send({ org: null, job: null }, request));
  const vault = new Vault(provider, s.CHURNGRID_EARLIER_KEY ? [local(s.CHURNGRID_EARLIER_KEY)] : []);
  const s3 = makeS3(s);
  const anchors = new LockedAnchors({ s3, bucket: s.CHURNGRID_S3_ANCHORS, days: s.CHURNGRID_ANCHOR_DAYS });
  const breached = breachedList(async (url, headers) => {
    const answer = await outside.send({ org: null, job: null }, { method: 'GET', url, headers }, 1024 * 1024);
    if (answer.status !== 200) throw new Error('No list');
    return answer.body;
  });
  const store = new Store({ s3, bucket: s.CHURNGRID_S3_FILES, vault, db });
  const copies = new Copies(store);
  const engine = new Inside(s.CHURNGRID_ENGINE);
  const reader = new Inside(s.CHURNGRID_READER);
  const guard = new Inside(s.CHURNGRID_GUARD);
  const us = s.CHURNGRID_AWS_ACCESS;
  const roles = us && new Roles({ arn: us.arn, credentials: us, outside });
  const address = s.CHURNGRID_ADDRESS;
  const auth = new Auth({
    db,
    vault,
    anchors,
    outside: {
      texts: (org, name) => outside.texts({ org, job: null }, name),
      send: (org, request) => outside.send({ org, job: null }, request, 1024 * 1024),
    },
    address,
    breached,
  });
  const toHubSpot = {
    db,
    vault,
    outside,
    address,
    app:
      s.CHURNGRID_HUBSPOT_ID && s.CHURNGRID_HUBSPOT_SECRET
        ? { id: s.CHURNGRID_HUBSPOT_ID, secret: s.CHURNGRID_HUBSPOT_SECRET }
        : undefined,
  };
  const hubspot = new HubSpot(toHubSpot);
  const apps = s.CHURNGRID_BOOKS_APPS ?? {};
  const approvals = new Approvals({ db, vault, outside, address: s.CHURNGRID_ADDRESS, apps });
  return {
    db,
    auth,
    digests: new Digests({ db, address, people: (tenant) => auth.everyone(tenant), mail: Boolean(s.CHURNGRID_MAIL) }),
    mailer: s.CHURNGRID_MAIL ? new Mailer(outside, { url: s.CHURNGRID_MAIL, from: s.CHURNGRID_MAIL_FROM }) : undefined,
    tokens,
    outside,
    vault,
    store,
    roles,
    approvals,
    guard: s.CHURNGRID_GUARD,
    keys: new Keys(db),
    webhooks: new Webhooks({ db, vault, outside: hooksOutside }),
    hubspot,
    evaluations: new Evaluations(
      toHubSpot,
      hubspot,
      (tenant, asked) => lastScore(db, tenant, asked),
      (tx, tenant, asked) => isErased(tx, vault, tenant, asked),
    ),
    hooksOutside,
    connections: new Connections({ db, store, vault, roles, hubspot, approvals }, s.CHURNGRID_OUTGOING),
    uploads: new Uploads({ db, store }),
    sources: new Sources({ db, store, vault, approvals }, copies),
    maps: new Maps({ db, store }, copies, queueUpdate),
    questions: new Questions({ db }),
    recipes: new Recipes({ db, store, vault, outside }),
    enrich: new Enrich({ db, vault, outside }),
    models: new Models({ db, store }),
    goingLive: new GoingLive({ db }, afterLive),
    history: new History(db),
    comparing: new Comparing({ db, store }),
    scores: new Scores({ db, store }, copies),
    batches: new Batches({ db, store }, copies),
    lists: new Lists({ db }),
    records: new Records({ db, vault }, askOutside),
    health: new Health({ db, store }, copies),
    notifications: new Notifications({ db }),
    actions: new Actions({ db }),
    watching: new Watching({ db }),
    single: new SingleScores({ db, store, engine, tokens, vault }, copies),
    privacy: new Privacy({ db, store, vault }),
    reports: new Reports({ db, store, people: (tenant) => auth.everyone(tenant) }),
    anchors,
    shelf: new NoteShelf({ s3, bucket: s.CHURNGRID_S3_NOTES }),
    installation: new Installation({
      db,
      release: s.CHURNGRID_RELEASE,
      mail: Boolean(s.CHURNGRID_MAIL),
      ask: {
        storage: () => bucketAnswers(s3, s.CHURNGRID_S3_FILES),
        engine: () => engine.answers(),
        reader: () => reader.answers(),
        guard: () => guard.answers(),
      },
    }),
    engine,
    reader,
  };
}
