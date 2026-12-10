import type Database from 'better-sqlite3';
import type { Migration } from './001_academic_offer_and_sessions.js';

export const migration009ObjectBatchReservation: Migration = {
  version: '009',
  name: 'reserva_lote_objetos',
  up(db: Database.Database): void {
    const hasReservation = db
      .prepare("SELECT 1 FROM pragma_table_info('objeto_privado') WHERE name = ?")
      .get('reserva_expira_en');

    if (!hasReservation) {
      db.exec(
        'ALTER TABLE objeto_privado ADD COLUMN reserva_expira_en TEXT NULL;',
      );
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_objeto_privado_reserva_pendiente
        ON objeto_privado(estado, reserva_expira_en)
        WHERE estado = 'PENDIENTE' AND reserva_expira_en IS NOT NULL;
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 009 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
