import type Database from 'better-sqlite3';
import type { Migration } from './001_academic_offer_and_sessions.js';

const HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${HEX.repeat(8)}-${HEX.repeat(4)}-[1-8]${HEX.repeat(3)}-[89ab]${HEX.repeat(3)}-${HEX.repeat(12)}`;

export const migration012ReferenceVersionsAndEvents: Migration = {
  version: '012',
  name: 'versiones_referencia_y_eventos',
  requiresForeignKeysOff: true,
  up(db: Database.Database): void {
    db.exec(`
      CREATE TABLE referencia_examen_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        examen_id TEXT NOT NULL REFERENCES examen(id) ON DELETE RESTRICT,
        objeto_enunciado_id TEXT NOT NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
        enunciado_sha256 TEXT NOT NULL CHECK (length(enunciado_sha256) = 64),
        modelo TEXT NOT NULL CHECK (length(trim(modelo)) > 0),
        ejercicios_json TEXT NOT NULL CHECK (length(ejercicios_json) > 2),
        creado_en TEXT NOT NULL,
        vigente INTEGER NOT NULL DEFAULT 1 CHECK (vigente IN (0, 1))
      );
      INSERT INTO referencia_examen_nueva
        (id, examen_id, objeto_enunciado_id, enunciado_sha256, modelo, ejercicios_json, creado_en)
        SELECT id, examen_id, objeto_enunciado_id, enunciado_sha256, modelo, ejercicios_json, creado_en
        FROM referencia_examen;
      DROP TABLE referencia_examen;
      ALTER TABLE referencia_examen_nueva RENAME TO referencia_examen;
      CREATE UNIQUE INDEX idx_referencia_vigente ON referencia_examen(examen_id) WHERE vigente = 1;
      CREATE TRIGGER referencia_inmutable BEFORE UPDATE OF
        id, examen_id, objeto_enunciado_id, enunciado_sha256, modelo, ejercicios_json, creado_en ON referencia_examen
      BEGIN SELECT RAISE(ABORT, 'Reference versions are immutable'); END;
      CREATE TRIGGER referencia_conservada BEFORE DELETE ON referencia_examen
      BEGIN SELECT RAISE(ABORT, 'Reference versions must be retained'); END;

      CREATE TABLE confirmacion_referencia (
        examen_id TEXT NOT NULL REFERENCES examen(id) ON DELETE RESTRICT,
        docente_id TEXT NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
        clave TEXT NOT NULL,
        huella TEXT NOT NULL,
        referencia_id TEXT NOT NULL REFERENCES referencia_examen(id) ON DELETE RESTRICT,
        PRIMARY KEY (examen_id, docente_id, clave)
      );

      ALTER TABLE cuadernillo ADD COLUMN version_cuadernillo_comparada INTEGER
        CHECK (version_cuadernillo_comparada = version);
      UPDATE cuadernillo SET version_cuadernillo_comparada = version
        WHERE referencia_comparada_id IS NOT NULL;

      CREATE TABLE evento_examen (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        examen_id TEXT NOT NULL REFERENCES examen(id) ON DELETE CASCADE,
        cuadernillo_id TEXT,
        cambio TEXT NOT NULL
      );
      CREATE INDEX idx_evento_examen_cursor ON evento_examen(examen_id, id);
      CREATE TRIGGER evento_examen_estado AFTER UPDATE OF estado_referencia ON examen
        WHEN NEW.estado_referencia IS NOT OLD.estado_referencia
      BEGIN
        INSERT INTO evento_examen(examen_id, cambio) VALUES (NEW.id, 'estado');
      END;
      CREATE TRIGGER evento_referencia_version AFTER INSERT ON referencia_examen WHEN NEW.vigente = 1
      BEGIN
        INSERT INTO evento_examen(examen_id, cambio) VALUES (NEW.examen_id, 'version');
      END;
      CREATE TRIGGER evento_cuadernillo_recepcion AFTER INSERT ON cuadernillo
      BEGIN
        INSERT INTO evento_examen(examen_id, cuadernillo_id, cambio) VALUES (NEW.examen_id, NEW.id, 'recepcion');
      END;
      CREATE TRIGGER evento_cuadernillo_estado AFTER UPDATE OF estado, informe_disponible ON cuadernillo
        WHEN NEW.estado IS NOT OLD.estado OR NEW.informe_disponible IS NOT OLD.informe_disponible
      BEGIN
        INSERT INTO evento_examen(examen_id, cuadernillo_id, cambio) VALUES (
          NEW.examen_id, NEW.id, CASE WHEN NEW.informe_disponible = 1 THEN 'informe'
            WHEN NEW.estado IN ('TRANSCRIBIENDO', 'COMPARANDO', 'GENERANDO_PDF') THEN 'avance' ELSE 'estado' END
        );
      END;
      CREATE TRIGGER evento_cuadernillo_pagina AFTER INSERT ON cuadernillo_transcripcion_pagina
      BEGIN
        INSERT INTO evento_examen(examen_id, cuadernillo_id, cambio)
          SELECT examen_id, id, 'avance' FROM cuadernillo WHERE id = NEW.cuadernillo_id;
      END;
      CREATE TRIGGER evento_examen_retencion AFTER INSERT ON evento_examen WHEN NEW.id % 256 = 0
      BEGIN
        DELETE FROM evento_examen WHERE id <= NEW.id - 10000;
      END;
    `);
    if ((db.pragma('foreign_key_check') as unknown[]).length !== 0) {
      throw new Error('Migration 012 found inconsistent foreign keys.');
    }
  },
};
