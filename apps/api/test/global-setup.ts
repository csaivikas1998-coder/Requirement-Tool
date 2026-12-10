import { Client } from 'pg';
import { migrate } from '../src/db/migrate';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rm:rm@localhost:5432/rm_test';

/** Fresh schema for every test run, built only from the real migrations. */
export default async function setup(): Promise<void> {
  const c = new Client({ connectionString: TEST_DATABASE_URL });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(TEST_DATABASE_URL, undefined, () => undefined);
}
