import type Database from 'better-sqlite3';
import { openSqliteDatabase } from './database.service.js';
import { resolveDatabasePath } from './resolve-database-path.js';
import { AcademicOfferConflictError, seedDemoData } from './seed.js';

function runSeedCli(): number {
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
        operacion: 'db:seed',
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
          operacion: 'db:seed',
          evento: 'base_no_disponible',
          motivo: 'database_open_failed',
        })}\n`,
      );
      return 1;
    }

    const hasMigrationsTable = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'migraciones_aplicadas'",
      )
      .get();
    const hasRequiredMigration = hasMigrationsTable
      ? db
          .prepare(
            "SELECT 1 FROM migraciones_aplicadas WHERE version = '007' LIMIT 1",
          )
          .get()
      : undefined;
    if (!hasRequiredMigration) {
      process.stderr.write(
        `${JSON.stringify({
          operacion: 'db:seed',
          evento: 'esquema_no_migrado',
          motivo:
            'La base de datos no tiene aplicadas las migraciones requeridas (minimo 007). Ejecute primero: npm run db:migrate',
        })}\n`,
      );
      return 1;
    }

    const summary = seedDemoData(db);
    process.stdout.write(
      `${JSON.stringify({
        operacion: 'db:seed',
        databasePath,
        totales: summary,
      })}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof AcademicOfferConflictError) {
      process.stderr.write(
        `${JSON.stringify({
          operacion: 'db:seed',
          evento: 'conflicto_carga_oferta',
          entidad: error.entity,
          fila: error.rowNumber,
          motivo: error.reasonCode,
        })}\n`,
      );
      return 1;
    }

    const safeReason =
      error instanceof Error ? error.name : 'unexpected_seed_error';
    process.stderr.write(
      `${JSON.stringify({
        operacion: 'db:seed',
        evento: 'carga_fallida',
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

process.exitCode = runSeedCli();
