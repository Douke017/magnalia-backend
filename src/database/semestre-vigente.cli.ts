import type Database from 'better-sqlite3';
import { openSqliteDatabase } from './database.service.js';
import { resolveDatabasePath } from './resolve-database-path.js';
import {
  SemestreNoEncontradoCliError,
  setSemestreVigente,
} from './semestre-vigente.js';

function parseTargetPeriodo(
  argv: readonly string[],
): { ok: true; periodo: string | null } | { ok: false; motivo: string } {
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
    motivo:
      'Uso requerido: npm run db:semestre-vigente -- --periodo <PERIODO> | --ninguno',
  };
}

function runSemestreVigenteCli(): number {
  const parsed = parseTargetPeriodo(process.argv);
  if (!parsed.ok) {
    process.stderr.write(
      `${JSON.stringify({
        operacion: 'db:semestre-vigente',
        evento: 'argumentos_invalidos',
        motivo: parsed.motivo,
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
        operacion: 'db:semestre-vigente',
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
          operacion: 'db:semestre-vigente',
          evento: 'base_no_disponible',
          motivo: 'database_open_failed',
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
          operacion: 'db:semestre-vigente',
          evento: 'esquema_no_migrado',
          motivo:
            'La base de datos requiere al menos la migracion 006. Ejecute primero: npm run db:migrate',
        })}\n`,
      );
      return 1;
    }

    const result = setSemestreVigente(db, parsed.periodo);
    process.stdout.write(
      `${JSON.stringify({
        operacion: 'db:semestre-vigente',
        vigente: result.vigente,
      })}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof SemestreNoEncontradoCliError) {
      process.stderr.write(
        `${JSON.stringify({
          operacion: 'db:semestre-vigente',
          evento: 'semestre_no_encontrado',
          motivo: error.message,
        })}\n`,
      );
      return 1;
    }

    process.stderr.write(
      `${JSON.stringify({
        operacion: 'db:semestre-vigente',
        evento: 'actualizacion_fallida',
        motivo: error instanceof Error ? error.name : 'unexpected_error',
      })}\n`,
    );
    return 1;
  } finally {
    if (db?.open) {
      db.close();
    }
  }
}

process.exitCode = runSemestreVigenteCli();
