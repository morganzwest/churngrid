import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { PASSWORD } from './containers.ts';

/** An empty database with a name of its own. The connection that made it stays open, which keeps the server running. */
export async function makeDatabase(port: number, name = `t_${randomBytes(6).toString('hex')}`) {
  const at = (database: string) => `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/${database}`;
  const server = postgres(at('postgres'), { max: 1, onnotice: () => {} });
  await server.unsafe(`create database ${name} template template0`);
  return {
    name,
    admin: at(name),
    drop: async () => {
      await server.unsafe(`drop database if exists ${name} with (force)`);
      await server.end();
    },
  };
}
