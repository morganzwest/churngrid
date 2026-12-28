/** Run once before a new version starts: roles, tables and buckets. Safe to run again. */
import { migrate, prepareRoles } from '@churngrid/db';
import { prepareBuckets } from '@churngrid/storage';
import { guessable, makeS3, readSettings } from './settings.ts';

const need = (name: string) => {
  const value = process.env[name];
  if (!value || guessable(value))
    throw new Error(`${name} in infra/.env is missing or easy to guess. Put in a new one: openssl rand -hex 24`);
  return value;
};
const settings = readSettings();
const app = new URL(settings.CHURNGRID_DATABASE_URL);
const as = (user: string, password: string) => {
  const url = new URL(app);
  url.username = user;
  url.password = encodeURIComponent(password);
  return url.toString();
};
const owner = need('CHURNGRID_OWNER_PASSWORD');
await prepareRoles(as(process.env.CHURNGRID_ADMIN_USER ?? 'postgres', need('CHURNGRID_ADMIN_PASSWORD')), {
  owner,
  app: decodeURIComponent(app.password),
  privacy: need('CHURNGRID_PRIVACY_PASSWORD'),
  backup: need('CHURNGRID_BACKUP_PASSWORD'),
});
const ran = await migrate(as('churngrid_owner', owner), process.env.CHURNGRID_MIGRATIONS);
await prepareBuckets(makeS3(settings), { files: settings.CHURNGRID_S3_FILES, anchors: settings.CHURNGRID_S3_ANCHORS });
process.stdout.write(`Ready. ${ran.length} migrations ran\n`);
