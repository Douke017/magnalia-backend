import type Database from 'better-sqlite3';
import { runImmediateTransaction } from './database.service.js';
import {
  type Migration,
  migration001AcademicOfferAndSessions,
} from './migrations/001_academic_offer_and_sessions.js';
import { migration002NonNullKeysAndUuidFormat } from './migrations/002_non_null_keys_and_uuid_format.js';
import { migration003CanonicalUuids } from './migrations/003_canonical_uuids.js';
import { migration004AcademicSetupAndRoster } from './migrations/004_academic_setup_and_roster.js';
import { migration005StatementsAndReferences } from './migrations/005_statements_and_references.js';
import { migration006CurrentTerm } from './migrations/006_current_term.js';
import { migration007AtomicReconciliation } from './migrations/007_atomic_reconciliation.js';
import { migration008BookletsAndPages } from './migrations/008_booklets_and_pages.js';
import { migration009ObjectBatchReservation } from './migrations/009_object_batch_reservation.js';
import { migration010BookletProcessing } from './migrations/010_booklet_processing.js';
import { migration011BookletReports } from './migrations/011_booklet_reports.js';

import { migration012ReferenceVersionsAndEvents } from './migrations/012_reference_versions_and_events.js';
import { migration013BookletResultAssessment } from './migrations/013_booklet_result_assessment.js';

export const REGISTERED_MIGRATIONS: readonly Migration[] = [
  migration001AcademicOfferAndSessions,
  migration002NonNullKeysAndUuidFormat,
  migration003CanonicalUuids,
  migration004AcademicSetupAndRoster,
  migration005StatementsAndReferences,
  migration006CurrentTerm,
  migration007AtomicReconciliation,
  migration008BookletsAndPages,
  migration009ObjectBatchReservation,
  migration010BookletProcessing,
  migration011BookletReports,
  migration012ReferenceVersionsAndEvents,
  migration013BookletResultAssessment,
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
