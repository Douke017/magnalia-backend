import type Database from 'better-sqlite3';
import {
  Migration,
  migration001OfertaAcademicaYSesiones,
} from './migrations/001_oferta_academica_y_sesiones.js';

export const REGISTERED_MIGRATIONS: readonly Migration[] = [
  migration001OfertaAcademicaYSesiones,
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
      version TEXT PRIMARY KEY,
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
  }

  return { applied, skipped };
}
