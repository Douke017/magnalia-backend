import type Database from 'better-sqlite3';
import type { Migration } from './001_academic_offer_and_sessions.js';

export const migration006CurrentTerm: Migration = {
  version: '006',
  name: 'semestre_vigente',
  up(db: Database.Database): void {
    db.exec(`
      ALTER TABLE semestre
        ADD COLUMN vigente INTEGER NOT NULL DEFAULT 0 CHECK (vigente IN (0, 1));

      CREATE UNIQUE INDEX idx_semestre_unico_vigente
        ON semestre(vigente)
        WHERE vigente = 1;
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 006 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
