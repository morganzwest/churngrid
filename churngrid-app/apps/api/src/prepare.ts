/** Run once before a new version starts: roles, tables and buckets. Safe to run again. */
import { connect, migrate, prepareRoles, sql } from '@churngrid/db';
import { NoteShelf, prepareBuckets } from '@churngrid/storage';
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
const s3 = makeS3(settings);
const { CHURNGRID_S3_FILES: files, CHURNGRID_S3_ANCHORS: anchors, CHURNGRID_S3_NOTES: notes } = settings;
await prepareBuckets(s3, { files, anchors, notes });
// A backup from before there was a list of what a restore may not undo cannot know that it is one. The list does
const shelf = new NoteShelf({ s3, bucket: notes });
if (ran.includes('0053_notes.sql') && ((await shelf.last()) !== undefined || (await shelf.isMissing()))) {
  const keeper = connect(as('churngrid_privacy', need('CHURNGRID_PRIVACY_PASSWORD')), { max: 1 });
  await keeper.withoutTenant((tx) => tx.execute(sql`select churngrid.notes_hold()`));
  await keeper.close();
}
process.stdout.write(`Ready. ${ran.length} migrations ran\n`);
