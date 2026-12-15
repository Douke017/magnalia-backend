import 'dotenv/config';
import { migratePostgres, readPostgresUrl } from './postgres-migrator.js';
import { AcademicOfferConflictError, seedDemoData } from './seed.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

async function runSeedCli(): Promise<number> {
  let databaseUrl: string;
  try {
    databaseUrl = readPostgresUrl();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Error de configuracion de DATABASE_URL.';
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:seed',
        event: 'invalid_configuration',
        reason: message,
      })}\n`,
    );
    return 1;
  }

  const pool = openPostgresPool(databaseUrl);
  try {
    await migratePostgres(pool);
    const db = new SqlConnection(pool);
    const summary = await seedDemoData(db);
    process.stdout.write(
      `${JSON.stringify({
        operation: 'db:seed',
        totals: summary,
      })}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof AcademicOfferConflictError) {
      process.stderr.write(
        `${JSON.stringify({
          operation: 'db:seed',
          event: 'offer_import_conflict',
          entity: error.entity,
          row: error.rowNumber,
          reason: error.reasonCode,
        })}\n`,
      );
      return 1;
    }

    const safeReason =
      error instanceof Error ? error.name : 'unexpected_seed_error';
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:seed',
        event: 'import_failed',
        reason: safeReason,
      })}\n`,
    );
    return 1;
  } finally {
    await pool.end();
  }
}

runSeedCli()
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    process.exitCode = 1;
  });
