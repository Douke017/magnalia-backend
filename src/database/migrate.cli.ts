import type Database from 'better-sqlite3';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import { resolveDatabasePath } from './resolve-database-path.js';

function runMigrateCli(): number {
  let databasePath: string;
  try {
    databasePath = resolveDatabasePath();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Error de configuracion de DATABASE_PATH.';
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:migrate',
        event: 'invalid_configuration',
        reason: message,
      })}\n`,
    );
    return 1;
  }

  let db: Database.Database | undefined;
  try {
    try {
      db = openSqliteDatabase(databasePath);
    } catch {
      process.stderr.write(
        `${JSON.stringify({
          operation: 'db:migrate',
          event: 'database_unavailable',
          reason: 'database_open_failed',
        })}\n`,
      );
      return 1;
    }

    const result = runMigrations(db);
    process.stdout.write(
      `${JSON.stringify({
        operation: 'db:migrate',
        databasePath,
        applied: result.applied,
        omitted: result.skipped,
      })}\n`,
    );
    return 0;
  } catch (error) {
    const safeReason =
      error instanceof Error ? error.message : 'unexpected_migrate_error';
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:migrate',
        event: 'migration_failed',
        reason: safeReason,
      })}\n`,
    );
    return 1;
  } finally {
    if (db?.open) {
      db.close();
    }
  }
}

process.exitCode = runMigrateCli();
