import type Database from 'better-sqlite3';
import type { Migration } from './001_academic_offer_and_sessions.js';

export const migration007AtomicReconciliation: Migration = {
  version: '007',
  name: 'reconciliacion_atomica',
  up(db: Database.Database): void {
    db.exec(`
      ALTER TABLE objeto_privado
        ADD COLUMN reconciliacion_en TEXT NULL;

      CREATE INDEX idx_objeto_privado_reconciliacion
        ON objeto_privado(estado, reconciliacion_en, creado_en)
        WHERE estado = 'PENDIENTE';
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 007 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
