import { Kysely, PostgresDialect, Transaction } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './schema';

// bigint (int8) columns come back as strings by default; our counters fit in a JS number.
types.setTypeParser(20, (v) => Number(v));

export type Database = Kysely<DB>;
export type Tx = Transaction<DB>;

export const DATABASE = Symbol('DATABASE');

export function createDatabase(connectionString: string): Database {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 10 }) }) });
}

/** JSON columns are written as text and cast by Postgres. */
export function json(value: unknown): string {
  return JSON.stringify(value);
}
