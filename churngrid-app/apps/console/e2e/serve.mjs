// Starts the console exactly as it ships, on this machine only. Its port and the API's can be given
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [port = '23010', api = '23011'] = process.argv.slice(2);
const at = (path) => fileURLToPath(new URL(`../.next/${path}`, import.meta.url));
cpSync(at('static'), at('standalone/apps/console/.next/static'), { recursive: true });
Object.assign(process.env, {
  PORT: port,
  HOSTNAME: 'localhost',
  CHURNGRID_API: `http://127.0.0.1:${api}`,
  CHURNGRID_COMPONENTS: 'on',
  NODE_ENV: 'production',
});
await import(new URL('../.next/standalone/apps/console/server.js', import.meta.url).href);
