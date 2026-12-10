import type Database from 'better-sqlite3';
import { openSqliteDatabase } from './database.service.js';
import { resolveDatabasePath } from './resolve-database-path.js';
import {
  TermNotFoundCliError,
  setCurrentTerm,
} from './current-term.js';

function parseTargetPeriod(
  argv: readonly string[],
): { ok: true; periodo: string | null } | { ok: false; reason: string } {
  const args = argv.slice(2);
  if (args.length === 1 && args[0] === '--ninguno') {
    return { ok: true, periodo: null };
  }
  if (
    args.length === 2 &&
    args[0] === '--periodo' &&
    args[1]!.trim().length > 0
  ) {
    return { ok: true, periodo: args[1]!.trim() };
  }
  return {
    ok: false,
    reason:
      'Uso requerido: npm run db:semestre-vigente -- --periodo <PERIODO> | --ninguno',
  };
}

function runCurrentTermCli(): number {
  const parsed = parseTargetPeriod(process.argv);
  if (!parsed.ok) {
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:current-term',
        event: 'invalid_arguments',
        reason: parsed.reason,
      })}\n`,
    );
    return 1;
  }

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
        operation: 'db:current-term',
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
          operation: 'db:current-term',
          event: 'database_unavailable',
          reason: 'database_open_failed',
        })}\n`,
      );
      return 1;
    }

    const hasMigration = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migraciones_aplicadas'",
      )
      .get()
      ? db
          .prepare(
            "SELECT 1 FROM migraciones_aplicadas WHERE version = '006' LIMIT 1",
          )
          .get()
      : undefined;

    if (!hasMigration) {
      process.stderr.write(
        `${JSON.stringify({
          operation: 'db:current-term',
          event: 'unmigrated_schema',
          reason:
            'La base de datos requiere al menos la migracion 006. Ejecute primero: npm run db:migrate',
        })}\n`,
      );
      return 1;
    }

    const result = setCurrentTerm(db, parsed.periodo);
    process.stdout.write(
      `${JSON.stringify({
        operation: 'db:current-term',
        vigente: result.vigente,
      })}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof TermNotFoundCliError) {
      process.stderr.write(
        `${JSON.stringify({
          operation: 'db:current-term',
          event: 'term_not_found',
          reason: error.message,
        })}\n`,
      );
      return 1;
    }

    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:current-term',
        event: 'update_failed',
        reason: error instanceof Error ? error.name : 'unexpected_error',
      })}\n`,
    );
    return 1;
  } finally {
    if (db?.open) {
      db.close();
    }
  }
}

process.exitCode = runCurrentTermCli();
