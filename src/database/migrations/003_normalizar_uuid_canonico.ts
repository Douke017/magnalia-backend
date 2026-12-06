import type Database from 'better-sqlite3';
import { isValidUuid } from '../../common/validation/uuid.js';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

const LOWER_HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${LOWER_HEX.repeat(8)}-${LOWER_HEX.repeat(4)}-[1-8]${LOWER_HEX.repeat(3)}-[89ab]${LOWER_HEX.repeat(3)}-${LOWER_HEX.repeat(12)}`;

const UUID_TABLES = [
  'persona',
  'materia',
  'semestre',
  'paralelo',
  'sesion',
] as const;

const FK_UUID_COLUMNS: ReadonlyArray<{
  readonly table: string;
  readonly column: string;
}> = [
  { table: 'paralelo', column: 'materia_id' },
  { table: 'paralelo', column: 'semestre_id' },
  { table: 'paralelo', column: 'docente_id' },
  { table: 'sesion', column: 'docente_id' },
];

function assertCanonicalNormalizationSafe(db: Database.Database): void {
  const problems: string[] = [];

  for (const table of UUID_TABLES) {
    const rows = db.prepare(`SELECT id FROM ${table}`).all() as Array<{
      id: unknown;
    }>;

    let invalidCount = 0;
    const seenCanonical = new Set<string>();
    const collisions = new Set<string>();

    for (const row of rows) {
      if (typeof row.id !== 'string' || !isValidUuid(row.id)) {
        invalidCount += 1;
        continue;
      }
      const canonical = row.id.toLowerCase();
      if (seenCanonical.has(canonical)) {
        collisions.add(canonical);
      } else {
        seenCanonical.add(canonical);
      }
    }

    if (invalidCount > 0) {
      problems.push(`${table} (${invalidCount} fila(s) con id nulo o no UUID)`);
    }
    if (collisions.size > 0) {
      problems.push(
        `${table} (${collisions.size} colision(es) de UUID al normalizar a minusculas)`,
      );
    }
  }

  for (const { table, column } of FK_UUID_COLUMNS) {
    const rows = db
      .prepare(`SELECT ${column} AS ref_id FROM ${table}`)
      .all() as Array<{ ref_id: unknown }>;
    const invalidRefCount = rows.filter(
      (row) => typeof row.ref_id !== 'string' || !isValidUuid(row.ref_id),
    ).length;
    if (invalidRefCount > 0) {
      problems.push(
        `${table}.${column} (${invalidRefCount} referencia(s) con UUID invalido)`,
      );
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Migracion 003 abortada por filas incompatibles con el contrato UUID canonico: ${problems.join(', ')}. Corrija o elimine esas filas antes de aplicar la migracion.`,
    );
  }
}

export const migration003NormalizarUuidCanonico: Migration = {
  version: '003',
  name: 'normalizar_uuid_canonico',
  requiresForeignKeysOff: true,
  up(db: Database.Database): void {
    assertCanonicalNormalizationSafe(db);

    db.exec(`
      CREATE TABLE persona_canonica (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        correo_universitario TEXT NOT NULL UNIQUE COLLATE NOCASE,
        nombre_completo TEXT NOT NULL,
        ci TEXT NULL,
        perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
        google_sub TEXT NULL UNIQUE,
        creado_en TEXT NOT NULL
      );
      INSERT INTO persona_canonica (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
      SELECT lower(id), correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en FROM persona;

      CREATE TABLE materia_canonica (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        codigo TEXT NOT NULL UNIQUE,
        nombre TEXT NOT NULL
      );
      INSERT INTO materia_canonica (id, codigo, nombre)
      SELECT lower(id), codigo, nombre FROM materia;

      CREATE TABLE semestre_canonica (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        periodo TEXT NOT NULL UNIQUE
      );
      INSERT INTO semestre_canonica (id, periodo)
      SELECT lower(id), periodo FROM semestre;

      CREATE TABLE paralelo_canonica (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        materia_id TEXT NOT NULL CHECK (length(materia_id) = 36 AND materia_id GLOB '${CANONICAL_UUID_GLOB}'),
        semestre_id TEXT NOT NULL CHECK (length(semestre_id) = 36 AND semestre_id GLOB '${CANONICAL_UUID_GLOB}'),
        docente_id TEXT NOT NULL CHECK (length(docente_id) = 36 AND docente_id GLOB '${CANONICAL_UUID_GLOB}'),
        designacion TEXT NOT NULL,
        FOREIGN KEY (materia_id) REFERENCES materia(id) ON DELETE RESTRICT,
        FOREIGN KEY (semestre_id) REFERENCES semestre(id) ON DELETE RESTRICT,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT,
        UNIQUE (materia_id, semestre_id, designacion)
      );
      INSERT INTO paralelo_canonica (id, materia_id, semestre_id, docente_id, designacion)
      SELECT lower(id), lower(materia_id), lower(semestre_id), lower(docente_id), designacion FROM paralelo;

      CREATE TABLE sesion_canonica (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        token_hash TEXT NOT NULL UNIQUE,
        docente_id TEXT NOT NULL CHECK (length(docente_id) = 36 AND docente_id GLOB '${CANONICAL_UUID_GLOB}'),
        creada_en TEXT NOT NULL,
        expira_en TEXT NOT NULL,
        revocada_en TEXT NULL,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE CASCADE
      );
      INSERT INTO sesion_canonica (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
      SELECT lower(id), token_hash, lower(docente_id), creada_en, expira_en, revocada_en FROM sesion;

      DROP TABLE sesion;
      DROP TABLE paralelo;
      DROP TABLE semestre;
      DROP TABLE materia;
      DROP TABLE persona;

      ALTER TABLE persona_canonica RENAME TO persona;
      ALTER TABLE materia_canonica RENAME TO materia;
      ALTER TABLE semestre_canonica RENAME TO semestre;
      ALTER TABLE paralelo_canonica RENAME TO paralelo;
      ALTER TABLE sesion_canonica RENAME TO sesion;

      CREATE INDEX idx_paralelo_docente_id ON paralelo(docente_id);
      CREATE INDEX idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);
      CREATE INDEX idx_sesion_docente_id ON sesion(docente_id);
      CREATE INDEX idx_sesion_expira_en ON sesion(expira_en);
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 003 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea tras normalizar UUIDs.`,
      );
    }
  },
};
