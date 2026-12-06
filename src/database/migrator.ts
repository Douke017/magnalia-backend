import type Database from 'better-sqlite3';
import {
  type Migration,
  migration001OfertaAcademicaYSesiones,
} from './migrations/001_oferta_academica_y_sesiones.js';
import { migration002ClavesNoNulasYFormatoUuid } from './migrations/002_claves_no_nulas_y_formato_uuid.js';
import { migration003NormalizarUuidCanonico } from './migrations/003_normalizar_uuid_canonico.js';

export const REGISTERED_MIGRATIONS: readonly Migration[] = [
  migration001OfertaAcademicaYSesiones,
  migration002ClavesNoNulasYFormatoUuid,
  migration003NormalizarUuidCanonico,
];

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export function runMigrations(
  db: Database.Database,
  migrations: readonly Migration[] = REGISTERED_MIGRATIONS,
): MigrationRunResult {
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS migraciones_aplicadas (
      version TEXT PRIMARY KEY NOT NULL,
      nombre TEXT NOT NULL,
      aplicada_en TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM migraciones_aplicadas')
    .all() as Array<{ version: string }>;
  const appliedSet = new Set(appliedRows.map((row) => row.version));

  const applied: string[] = [];
  const skipped: string[] = [];

  const insertMigration = db.prepare(
    'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES (?, ?, ?)',
  );

  for (const migration of migrations) {
    if (appliedSet.has(migration.version)) {
      skipped.push(migration.version);
      continue;
    }

    if (migration.requiresForeignKeysOff) {
      db.pragma('foreign_keys = OFF');
    }

    try {
      const applyTransaction = db.transaction(() => {
        migration.up(db);
        insertMigration.run(
          migration.version,
          migration.name,
          new Date().toISOString(),
        );
      });

      applyTransaction();
      applied.push(migration.version);
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  return { applied, skipped };
}
