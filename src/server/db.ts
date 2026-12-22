import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';

import * as schema from './schema.ts';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const options = { schema, casing: 'snake_case' } as const;

export interface Connection {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export function connectPostgres(url: string): Connection {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const db = drizzlePg(pool, options);
  return { db, migrate: () => migratePg(db, { migrationsFolder }), close: () => pool.end() };
}

/** Postgres running inside this process, for development and tests. Omit `dir` for in-memory. */
export async function connectEmbedded(dir?: string): Promise<Connection> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const client = new PGlite(dir);
  const db = drizzle(client, options);
  return { db, migrate: () => migrate(db, { migrationsFolder }), close: () => client.close() };
}
