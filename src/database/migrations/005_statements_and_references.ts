import type Database from 'better-sqlite3';
import type { Migration } from './001_academic_offer_and_sessions.js';

const LOWER_HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${LOWER_HEX.repeat(8)}-${LOWER_HEX.repeat(4)}-[1-8]${LOWER_HEX.repeat(3)}-[89ab]${LOWER_HEX.repeat(3)}-${LOWER_HEX.repeat(12)}`;

export const migration005StatementsAndReferences: Migration = {
  version: '005',
  name: 'enunciados_y_referencias',
  up(db: Database.Database): void {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_oauth_estado_expira_en
        ON oauth_estado(expira_en);

      CREATE TABLE objeto_privado (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        clave_almacenamiento TEXT NOT NULL UNIQUE CHECK (length(trim(clave_almacenamiento)) > 0),
        mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
        tamano_bytes INTEGER NOT NULL CHECK (tamano_bytes > 0),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE', 'CONFIRMADO', 'ELIMINADO')),
        creado_en TEXT NOT NULL,
        confirmado_en TEXT
      );

      CREATE INDEX idx_objeto_privado_pendiente
        ON objeto_privado(estado, creado_en)
        WHERE estado = 'PENDIENTE';

      CREATE TABLE clave_idempotencia (
        docente_id TEXT NOT NULL CHECK (length(docente_id) = 36 AND docente_id GLOB '${CANONICAL_UUID_GLOB}'),
        tipo_operacion TEXT NOT NULL CHECK (length(trim(tipo_operacion)) > 0),
        clave TEXT NOT NULL CHECK (length(clave) = 36 AND clave GLOB '${CANONICAL_UUID_GLOB}'),
        huella_solicitud TEXT NOT NULL CHECK (length(huella_solicitud) = 64),
        recurso_id TEXT NOT NULL CHECK (length(recurso_id) = 36 AND recurso_id GLOB '${CANONICAL_UUID_GLOB}'),
        creado_en TEXT NOT NULL,
        PRIMARY KEY (docente_id, tipo_operacion, clave),
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT
      );

      CREATE TABLE examen (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        paralelo_id TEXT NOT NULL CHECK (length(paralelo_id) = 36 AND paralelo_id GLOB '${CANONICAL_UUID_GLOB}'),
        elemento_id TEXT NOT NULL CHECK (length(elemento_id) = 36 AND elemento_id GLOB '${CANONICAL_UUID_GLOB}'),
        objeto_enunciado_id TEXT NOT NULL UNIQUE CHECK (length(objeto_enunciado_id) = 36 AND objeto_enunciado_id GLOB '${CANONICAL_UUID_GLOB}'),
        titulo TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
        puntaje_maximo REAL CHECK (puntaje_maximo IS NULL OR (puntaje_maximo > 0 AND puntaje_maximo <= 1000)),
        estado_referencia TEXT NOT NULL CHECK (estado_referencia IN ('EN_COLA', 'PROCESANDO', 'LISTA', 'REQUIERE_REVISION', 'FALLIDA')),
        incidencia_codigo TEXT CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN ('DEPENDENCIA_TEMPORAL', 'LECTURA_DUDOSA', 'REFERENCIA_INCOMPLETA', 'RESULTADO_INVALIDO', 'COMPILACION_FALLIDA')),
        incidencia_mensaje TEXT CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
        incidencia_reintentable INTEGER NOT NULL DEFAULT 0 CHECK (incidencia_reintentable IN (0, 1)),
        creado_en TEXT NOT NULL,
        actualizado_en TEXT NOT NULL,
        FOREIGN KEY (paralelo_id) REFERENCES paralelo(id) ON DELETE RESTRICT,
        FOREIGN KEY (elemento_id) REFERENCES elemento_competencia(id) ON DELETE RESTRICT,
        FOREIGN KEY (objeto_enunciado_id) REFERENCES objeto_privado(id) ON DELETE RESTRICT
      );

      CREATE INDEX idx_examen_paralelo_actualizado
        ON examen(paralelo_id, actualizado_en DESC);

      CREATE INDEX idx_examen_elemento_id
        ON examen(elemento_id);

      CREATE TABLE referencia_examen (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        examen_id TEXT NOT NULL UNIQUE CHECK (length(examen_id) = 36 AND examen_id GLOB '${CANONICAL_UUID_GLOB}'),
        objeto_enunciado_id TEXT NOT NULL CHECK (length(objeto_enunciado_id) = 36 AND objeto_enunciado_id GLOB '${CANONICAL_UUID_GLOB}'),
        enunciado_sha256 TEXT NOT NULL CHECK (length(enunciado_sha256) = 64),
        modelo TEXT NOT NULL CHECK (length(trim(modelo)) > 0),
        ejercicios_json TEXT NOT NULL CHECK (length(ejercicios_json) > 2),
        creado_en TEXT NOT NULL,
        FOREIGN KEY (examen_id) REFERENCES examen(id) ON DELETE RESTRICT,
        FOREIGN KEY (objeto_enunciado_id) REFERENCES objeto_privado(id) ON DELETE RESTRICT
      );

      CREATE TABLE trabajo_cola (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        tipo TEXT NOT NULL CHECK (length(trim(tipo)) > 0),
        recurso_id TEXT NOT NULL CHECK (length(recurso_id) = 36 AND recurso_id GLOB '${CANONICAL_UUID_GLOB}'),
        estado TEXT NOT NULL CHECK (estado IN ('EN_COLA', 'PROCESANDO', 'COMPLETADO', 'FALLIDO', 'REQUIERE_REVISION')),
        intentos INTEGER NOT NULL DEFAULT 0 CHECK (intentos >= 0),
        max_intentos INTEGER NOT NULL CHECK (max_intentos >= 1),
        lease_token TEXT,
        lease_expira_en TEXT,
        disponible_en TEXT NOT NULL,
        ultimo_error_codigo TEXT,
        creado_en TEXT NOT NULL,
        actualizado_en TEXT NOT NULL,
        UNIQUE (tipo, recurso_id)
      );

      CREATE INDEX idx_trabajo_cola_reclamable
        ON trabajo_cola(tipo, estado, disponible_en, lease_expira_en);
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 005 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
