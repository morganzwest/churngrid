/** Prepares the local database. A real installation passes its own addresses and passwords. */
import { migrate, prepareRoles } from './src/migrate.ts';

const local = 'local-development-only';
const at = process.env.CHURNGRID_DATABASE ?? '127.0.0.1:55432/churngrid';
const passwords = {
  owner: process.env.CHURNGRID_OWNER_PASSWORD ?? local,
  app: process.env.CHURNGRID_APP_PASSWORD ?? local,
  privacy: process.env.CHURNGRID_PRIVACY_PASSWORD ?? local,
};
const admin = process.env.CHURNGRID_ADMIN_PASSWORD ?? local;
if (!/^(127\.0\.0\.1|localhost)[:/]/.test(at) && [admin, ...Object.values(passwords)].includes(local)) {
  throw new Error('Set the four CHURNGRID_…_PASSWORD values. The local ones are refused anywhere but this machine.');
}
await prepareRoles(`postgres://postgres:${encodeURIComponent(admin)}@${at}`, passwords);
const ran = await migrate(`postgres://churngrid_owner:${encodeURIComponent(passwords.owner)}@${at}`);
console.log(ran.length ? `Ran ${ran.join(', ')}` : 'Already up to date');
