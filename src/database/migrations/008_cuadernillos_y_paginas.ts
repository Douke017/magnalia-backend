import type Database from 'better-sqlite3';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

const LOWER_HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${LOWER_HEX.repeat(8)}-${LOWER_HEX.repeat(4)}-[1-8]${LOWER_HEX.repeat(3)}-[89ab]${LOWER_HEX.repeat(3)}-${LOWER_HEX.repeat(12)}`;

export const migration008CuadernillosYPaginas: Migration = {
  version: '008',
  name: 'cuadernillos_y_paginas',
  up(db: Database.Database): void {
    db.exec(`
      CREATE TABLE cuadernillo (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        examen_id TEXT NOT NULL CHECK (length(examen_id) = 36 AND examen_id GLOB '${CANONICAL_UUID_GLOB}'),
        inscripcion_id TEXT NOT NULL CHECK (length(inscripcion_id) = 36 AND inscripcion_id GLOB '${CANONICAL_UUID_GLOB}'),
        version INTEGER NOT NULL CHECK (version >= 1),
        huella_paginas TEXT NOT NULL CHECK (length(huella_paginas) = 64),
        estado TEXT NOT NULL CHECK (estado IN (
          'EN_COLA',
          'TRANSCRIBIENDO',
          'ESPERA_REFERENCIA',
          'REQUIERE_REVISION',
          'COMPARANDO',
          'GENERANDO_PDF',
          'LISTO',
          'FALLIDO'
        )),
        puntaje_estimado REAL CHECK (puntaje_estimado IS NULL OR (puntaje_estimado >= 0 AND puntaje_estimado <= 1000)),
        transcripcion_json TEXT NOT NULL DEFAULT '[]' CHECK (length(transcripcion_json) >= 2),
        observaciones_json TEXT NOT NULL DEFAULT '[]' CHECK (length(observaciones_json) >= 2),
        incidencia_codigo TEXT CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN (
          'DEPENDENCIA_TEMPORAL',
          'LECTURA_DUDOSA',
          'REFERENCIA_INCOMPLETA',
          'RESULTADO_INVALIDO',
          'COMPILACION_FALLIDA'
        )),
        incidencia_mensaje TEXT CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
        incidencia_reintentable INTEGER NOT NULL DEFAULT 0 CHECK (incidencia_reintentable IN (0, 1)),
        informe_disponible INTEGER NOT NULL DEFAULT 0 CHECK (informe_disponible IN (0, 1)),
        creado_en TEXT NOT NULL,
        actualizado_en TEXT NOT NULL,
        UNIQUE (examen_id, inscripcion_id, version),
        UNIQUE (examen_id, inscripcion_id, huella_paginas),
        CHECK (informe_disponible = 0 OR estado = 'LISTO'),
        FOREIGN KEY (examen_id) REFERENCES examen(id) ON DELETE RESTRICT,
        FOREIGN KEY (inscripcion_id) REFERENCES inscripcion(id) ON DELETE RESTRICT
      );

      CREATE INDEX idx_cuadernillo_examen_actualizado
        ON cuadernillo(examen_id, actualizado_en DESC, version DESC);

      CREATE INDEX idx_cuadernillo_examen_inscripcion
        ON cuadernillo(examen_id, inscripcion_id, version DESC);

      CREATE TABLE cuadernillo_pagina (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        cuadernillo_id TEXT NOT NULL CHECK (length(cuadernillo_id) = 36 AND cuadernillo_id GLOB '${CANONICAL_UUID_GLOB}'),
        numero INTEGER NOT NULL CHECK (numero >= 1 AND numero <= 10),
        objeto_id TEXT NOT NULL UNIQUE CHECK (length(objeto_id) = 36 AND objeto_id GLOB '${CANONICAL_UUID_GLOB}'),
        creado_en TEXT NOT NULL,
        UNIQUE (cuadernillo_id, numero),
        FOREIGN KEY (cuadernillo_id) REFERENCES cuadernillo(id) ON DELETE RESTRICT,
        FOREIGN KEY (objeto_id) REFERENCES objeto_privado(id) ON DELETE RESTRICT
      );

      CREATE INDEX idx_cuadernillo_pagina_objeto
        ON cuadernillo_pagina(objeto_id);
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 008 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
