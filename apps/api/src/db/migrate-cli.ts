import { loadConfig } from '../config';
import { migrate } from './migrate';

async function main(): Promise<void> {
  const cfg = loadConfig({ ...process.env, AUTH_MODE: process.env.AUTH_MODE ?? 'dev' });
  const applied = await migrate(cfg.DATABASE_URL);
  console.log(applied.length ? `${applied.length} migration(s) applied` : 'database is up to date');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
