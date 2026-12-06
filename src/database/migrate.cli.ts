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
        operacion: 'db:migrate',
        evento: 'configuracion_invalida',
        motivo: message,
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
          operacion: 'db:migrate',
          evento: 'base_no_disponible',
          motivo: 'database_open_failed',
        })}\n`,
      );
      return 1;
    }

    const result = runMigrations(db);
    process.stdout.write(
      `${JSON.stringify({
        operacion: 'db:migrate',
        databasePath,
        aplicadas: result.applied,
        omitidas: result.skipped,
      })}\n`,
    );
    return 0;
  } catch (error) {
    const safeReason =
      error instanceof Error ? error.message : 'unexpected_migrate_error';
    process.stderr.write(
      `${JSON.stringify({
        operacion: 'db:migrate',
        evento: 'migracion_fallida',
        motivo: safeReason,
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
