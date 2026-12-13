import type { Migration } from './001_academic_offer_and_sessions.js';

export const migration013BookletResultAssessment: Migration = {
  version: '013',
  name: 'valoracion_resultado_cuadernillo',
  up(db): void {
    db.exec(`
      ALTER TABLE cuadernillo ADD COLUMN hojas_completas INTEGER NOT NULL DEFAULT 0
        CHECK (hojas_completas IN (0, 1));
      ALTER TABLE cuadernillo ADD COLUMN valoracion_resultado_json TEXT
        CHECK (valoracion_resultado_json IS NULL OR
          (json_valid(valoracion_resultado_json) AND referencia_comparada_id IS NOT NULL
            AND version_cuadernillo_comparada IS NOT NULL));
    `);
  },
};
