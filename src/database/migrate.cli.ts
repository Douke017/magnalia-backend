import 'dotenv/config';
import { SafeLogger } from '../common/logging/safe-logger.js';
import { migratePostgres, readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool } from './sql-connection.js';

async function run(): Promise<void> {
  const pool = openPostgresPool(readPostgresUrl());
  try {
    const applied = await migratePostgres(pool);
    SafeLogger.info({ operation: 'db:migrate', event: applied ? 'migration_applied' : 'schema_current' });
  } finally {
    await pool.end();
  }
}

run().catch((error: unknown) => {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : 'unexpected_error';
  SafeLogger.error({ operation: 'db:migrate', event: 'migration_failed', code });
  process.exitCode = 1;
});
