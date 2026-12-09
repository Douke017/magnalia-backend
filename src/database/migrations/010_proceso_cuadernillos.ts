import type Database from 'better-sqlite3';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

export const migration010ProcesoCuadernillos: Migration = {
  version: '010',
  name: 'proceso_cuadernillos',
  up(db: Database.Database): void {
    db.exec(`
      ALTER TABLE trabajo_cola ADD COLUMN etapa_cuadernillo TEXT
        CHECK (etapa_cuadernillo IN ('TRANSCRIBIENDO', 'COMPARANDO', 'GENERANDO_PDF'));

      CREATE TABLE cuadernillo_transcripcion_pagina (
        cuadernillo_id TEXT NOT NULL,
        numero INTEGER NOT NULL,
        modelo TEXT NOT NULL CHECK (length(trim(modelo)) > 0),
        pasos_json TEXT NOT NULL CHECK (json_valid(pasos_json) AND json_type(pasos_json) = 'array'),
        creado_en TEXT NOT NULL,
        PRIMARY KEY (cuadernillo_id, numero),
        FOREIGN KEY (cuadernillo_id, numero) REFERENCES cuadernillo_pagina(cuadernillo_id, numero)
          ON DELETE RESTRICT
      );

      ALTER TABLE cuadernillo ADD COLUMN referencia_comparada_id TEXT
        REFERENCES referencia_examen(id) ON DELETE RESTRICT;
      ALTER TABLE cuadernillo ADD COLUMN modelo_comparacion TEXT;

      -- Una transcripción consolidada en 3.2 puede quedar pendiente de comparación.
      UPDATE trabajo_cola SET etapa_cuadernillo = 'COMPARANDO'
      WHERE tipo = 'PROCESAR_CUADERNILLO' AND recurso_id IN (
        SELECT id FROM cuadernillo WHERE estado IN ('ESPERA_REFERENCIA', 'COMPARANDO')
      );

      UPDATE cuadernillo SET estado = 'COMPARANDO'
      WHERE estado = 'ESPERA_REFERENCIA' AND examen_id IN (
        SELECT id FROM examen WHERE estado_referencia = 'LISTA'
      );

      UPDATE trabajo_cola SET estado = 'EN_COLA', intentos = 0,
        lease_token = NULL, lease_expira_en = NULL, ultimo_error_codigo = NULL
      WHERE tipo = 'PROCESAR_CUADERNILLO' AND estado = 'COMPLETADO'
        AND recurso_id IN (SELECT id FROM cuadernillo WHERE estado = 'COMPARANDO');

      UPDATE cuadernillo SET estado = 'REQUIERE_REVISION',
        incidencia_codigo = 'REFERENCIA_INCOMPLETA',
        incidencia_mensaje = 'La solución de referencia del examen requiere revisión docente.',
        incidencia_reintentable = 0
      WHERE estado = 'ESPERA_REFERENCIA' AND examen_id IN (
        SELECT id FROM examen WHERE estado_referencia = 'REQUIERE_REVISION'
      );

      UPDATE trabajo_cola SET estado = 'REQUIERE_REVISION', ultimo_error_codigo = 'REFERENCIA_INCOMPLETA'
      WHERE tipo = 'PROCESAR_CUADERNILLO' AND estado = 'COMPLETADO' AND recurso_id IN (
        SELECT id FROM cuadernillo WHERE estado = 'REQUIERE_REVISION'
          AND incidencia_codigo = 'REFERENCIA_INCOMPLETA'
      );
    `);

    if ((db.pragma('foreign_key_check') as unknown[]).length !== 0) {
      throw new Error(
        'La migración 010 encontró claves foráneas inconsistentes.',
      );
    }
  },
};
