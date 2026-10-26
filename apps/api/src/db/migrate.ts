import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createPgDb } from './client';
import { loadEnv } from '../env';

const env = loadEnv();
const { db, close } = createPgDb(env.DATABASE_URL, 1);
try {
  await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder: env.MIGRATIONS_DIR });
  console.log('Migrations applied.');
} finally {
  await close();
}
