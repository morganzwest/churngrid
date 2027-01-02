import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { PASSWORD } from './containers.ts';

/**
 * An empty database with a name of its own, or a copy of one that nobody is connected to. The connection that made it
 * stays open, which keeps the server running.
 */
export async function makeDatabase(port: number, name = `t_${randomBytes(6).toString('hex')}`, from = 'template0') {
  const at = (database: string) => `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/${database}`;
  const server = postgres(at('postgres'), { max: 1, onnotice: () => {} });
  await server.unsafe(`create database ${name} template ${from}`);
  return {
    name,
    admin: at(name),
    drop: async () => {
      await server.unsafe(`drop database if exists ${name} with (force)`);
      await server.end();
    },
  };
}
