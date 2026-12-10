import type Database from 'better-sqlite3';
import { runImmediateTransaction } from './database.service.js';
import {
  type Migration,
  migration001OfertaAcademicaYSesiones,
} from './migrations/001_oferta_academica_y_sesiones.js';
import { migration002ClavesNoNulasYFormatoUuid } from './migrations/002_claves_no_nulas_y_formato_uuid.js';
import { migration003NormalizarUuidCanonico } from './migrations/003_normalizar_uuid_canonico.js';
import { migration004BaseAcademicaYNomina } from './migrations/004_base_academica_y_nomina.js';
import { migration005EnunciadosYReferencias } from './migrations/005_enunciados_y_referencias.js';
import { migration006SemestreVigente } from './migrations/006_semestre_vigente.js';
import { migration007ReconciliacionAtomica } from './migrations/007_reconciliacion_atomica.js';
import { migration008CuadernillosYPaginas } from './migrations/008_cuadernillos_y_paginas.js';
import { migration009ReservaLoteObjetos } from './migrations/009_reserva_lote_objetos.js';
import { migration010ProcesoCuadernillos } from './migrations/010_proceso_cuadernillos.js';
import { migration011InformesCuadernillo } from './migrations/011_informes_cuadernillo.js';

export const REGISTERED_MIGRATIONS: readonly Migration[] = [
  migration001OfertaAcademicaYSesiones,
  migration002ClavesNoNulasYFormatoUuid,
  migration003NormalizarUuidCanonico,
  migration004BaseAcademicaYNomina,
  migration005EnunciadosYReferencias,
  migration006SemestreVigente,
  migration007ReconciliacionAtomica,
  migration008CuadernillosYPaginas,
  migration009ReservaLoteObjetos,
  migration010ProcesoCuadernillos,
  migration011InformesCuadernillo,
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

  const applied: string[] = [];
  const skipped: string[] = [];

  const checkMigration = db.prepare(
    'SELECT 1 FROM migraciones_aplicadas WHERE version = ? LIMIT 1',
  );
  const insertMigration = db.prepare(
    'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES (?, ?, ?)',
  );

  for (const migration of migrations) {
    if (migration.requiresForeignKeysOff) {
      db.pragma('foreign_keys = OFF');
    }

    try {
      const wasApplied = runImmediateTransaction(db, (): boolean => {
        if (checkMigration.get(migration.version)) {
          return false;
        }
        migration.up(db);
        insertMigration.run(
          migration.version,
          migration.name,
          new Date().toISOString(),
        );
        return true;
      });

      if (wasApplied) {
        applied.push(migration.version);
      } else {
        skipped.push(migration.version);
      }
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  return { applied, skipped };
}
