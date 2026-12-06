import type Database from 'better-sqlite3';
import { isValidUuid } from '../../common/validation/uuid.js';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

const HEX = '[0-9a-fA-F]';
const UUID_GLOB = `${HEX.repeat(8)}-${HEX.repeat(4)}-[1-8]${HEX.repeat(3)}-[89abAB]${HEX.repeat(3)}-${HEX.repeat(12)}`;

const UUID_TABLES = [
  'persona',
  'materia',
  'semestre',
  'paralelo',
  'sesion',
] as const;

function assertExistingKeysCompatible(db: Database.Database): void {
  const problems: string[] = [];

  for (const table of UUID_TABLES) {
    const rows = db.prepare(`SELECT id FROM ${table}`).all() as Array<{
      id: unknown;
    }>;
    const invalidCount = rows.filter((row) => !isValidUuid(row.id)).length;
    if (invalidCount > 0) {
      problems.push(`${table} (${invalidCount} fila(s) con id nulo o no UUID)`);
    }
  }

  const invalidEstados = db
    .prepare(
      `SELECT COUNT(*) AS total FROM oauth_estado WHERE estado IS NULL OR length(trim(estado)) = 0`,
    )
    .get() as { total: number };
  if (invalidEstados.total > 0) {
    problems.push(
      `oauth_estado (${invalidEstados.total} fila(s) con estado nulo o vacio)`,
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Migracion 002 abortada por filas incompatibles con el contrato UUID: ${problems.join(', ')}. Corrija o elimine esas filas antes de aplicar la migracion.`,
    );
  }
}

export const migration002ClavesNoNulasYFormatoUuid: Migration = {
  version: '002',
  name: 'claves_no_nulas_y_formato_uuid',
  requiresForeignKeysOff: true,
  up(db: Database.Database): void {
    assertExistingKeysCompatible(db);

    db.exec(`
      CREATE TABLE persona_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${UUID_GLOB}'),
        correo_universitario TEXT NOT NULL UNIQUE COLLATE NOCASE,
        nombre_completo TEXT NOT NULL,
        ci TEXT NULL,
        perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
        google_sub TEXT NULL UNIQUE,
        creado_en TEXT NOT NULL
      );
      INSERT INTO persona_nueva (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
      SELECT id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en FROM persona;

      CREATE TABLE materia_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${UUID_GLOB}'),
        codigo TEXT NOT NULL UNIQUE,
        nombre TEXT NOT NULL
      );
      INSERT INTO materia_nueva (id, codigo, nombre)
      SELECT id, codigo, nombre FROM materia;

      CREATE TABLE semestre_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${UUID_GLOB}'),
        periodo TEXT NOT NULL UNIQUE
      );
      INSERT INTO semestre_nueva (id, periodo)
      SELECT id, periodo FROM semestre;

      CREATE TABLE paralelo_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${UUID_GLOB}'),
        materia_id TEXT NOT NULL,
        semestre_id TEXT NOT NULL,
        docente_id TEXT NOT NULL,
        designacion TEXT NOT NULL,
        FOREIGN KEY (materia_id) REFERENCES materia(id) ON DELETE RESTRICT,
        FOREIGN KEY (semestre_id) REFERENCES semestre(id) ON DELETE RESTRICT,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT,
        UNIQUE (materia_id, semestre_id, designacion)
      );
      INSERT INTO paralelo_nueva (id, materia_id, semestre_id, docente_id, designacion)
      SELECT id, materia_id, semestre_id, docente_id, designacion FROM paralelo;

      CREATE TABLE sesion_nueva (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${UUID_GLOB}'),
        token_hash TEXT NOT NULL UNIQUE,
        docente_id TEXT NOT NULL,
        creada_en TEXT NOT NULL,
        expira_en TEXT NOT NULL,
        revocada_en TEXT NULL,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE CASCADE
      );
      INSERT INTO sesion_nueva (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
      SELECT id, token_hash, docente_id, creada_en, expira_en, revocada_en FROM sesion;

      CREATE TABLE oauth_estado_nueva (
        estado TEXT PRIMARY KEY NOT NULL CHECK (length(trim(estado)) > 0),
        nonce TEXT NOT NULL,
        creado_en TEXT NOT NULL,
        expira_en TEXT NOT NULL,
        consumido_en TEXT NULL
      );
      INSERT INTO oauth_estado_nueva (estado, nonce, creado_en, expira_en, consumido_en)
      SELECT estado, nonce, creado_en, expira_en, consumido_en FROM oauth_estado;

      DROP TABLE sesion;
      DROP TABLE paralelo;
      DROP TABLE oauth_estado;
      DROP TABLE semestre;
      DROP TABLE materia;
      DROP TABLE persona;

      ALTER TABLE persona_nueva RENAME TO persona;
      ALTER TABLE materia_nueva RENAME TO materia;
      ALTER TABLE semestre_nueva RENAME TO semestre;
      ALTER TABLE paralelo_nueva RENAME TO paralelo;
      ALTER TABLE sesion_nueva RENAME TO sesion;
      ALTER TABLE oauth_estado_nueva RENAME TO oauth_estado;

      CREATE INDEX idx_paralelo_docente_id ON paralelo(docente_id);
      CREATE INDEX idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);
      CREATE INDEX idx_sesion_docente_id ON sesion(docente_id);
      CREATE INDEX idx_sesion_expira_en ON sesion(expira_en);
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 002 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea tras reconstruir el esquema.`,
      );
    }
  },
};
