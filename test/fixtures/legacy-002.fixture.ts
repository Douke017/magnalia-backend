import type Database from 'better-sqlite3';

const LEGACY_002_HEX = '[0-9a-fA-F]';
const LEGACY_002_UUID_GLOB = `${LEGACY_002_HEX.repeat(8)}-${LEGACY_002_HEX.repeat(4)}-[1-8]${LEGACY_002_HEX.repeat(3)}-[89abAB]${LEGACY_002_HEX.repeat(3)}-${LEGACY_002_HEX.repeat(12)}`;

export const LEGACY_002_UPPER_IDS = {
  docenteId: '1111AAAA-1111-4111-8111-111111111111',
  docenteEmail: 'legacy002.docente@ucb.edu.bo',
  materiaId: '5555BBBB-5555-4555-8555-555555555551',
  semestreId: '6666CCCC-6666-4666-8666-666666666661',
  paraleloA: 'AAAA1111-AAAA-4111-8111-111111111111',
  paraleloB: 'BBBB2222-BBBB-4222-8222-222222222222',
  sesionId: 'DDDD3333-DDDD-4333-8333-333333333333',
} as const;

/**
 * Crea una base SQLite con el esquema exacto de la migracion 002 anterior
 * (CHECK UUID insensible a mayusculas/minusculas) y versiones 001 y 002 ya
 * asentadas en migraciones_aplicadas, incluyendo claves y referencias en mayusculas.
 */
export function populateLegacy002Fixture(db: Database.Database): void {
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE migraciones_aplicadas (
      version TEXT PRIMARY KEY NOT NULL,
      nombre TEXT NOT NULL,
      aplicada_en TEXT NOT NULL
    );

    CREATE TABLE persona (
      id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${LEGACY_002_UUID_GLOB}'),
      correo_universitario TEXT NOT NULL UNIQUE COLLATE NOCASE,
      nombre_completo TEXT NOT NULL,
      ci TEXT NULL,
      perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
      google_sub TEXT NULL UNIQUE,
      creado_en TEXT NOT NULL
    );

    CREATE TABLE materia (
      id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${LEGACY_002_UUID_GLOB}'),
      codigo TEXT NOT NULL UNIQUE,
      nombre TEXT NOT NULL
    );

    CREATE TABLE semestre (
      id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${LEGACY_002_UUID_GLOB}'),
      periodo TEXT NOT NULL UNIQUE
    );

    CREATE TABLE paralelo (
      id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${LEGACY_002_UUID_GLOB}'),
      materia_id TEXT NOT NULL,
      semestre_id TEXT NOT NULL,
      docente_id TEXT NOT NULL,
      designacion TEXT NOT NULL,
      FOREIGN KEY (materia_id) REFERENCES materia(id) ON DELETE RESTRICT,
      FOREIGN KEY (semestre_id) REFERENCES semestre(id) ON DELETE RESTRICT,
      FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT,
      UNIQUE (materia_id, semestre_id, designacion)
    );

    CREATE TABLE sesion (
      id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${LEGACY_002_UUID_GLOB}'),
      token_hash TEXT NOT NULL UNIQUE,
      docente_id TEXT NOT NULL,
      creada_en TEXT NOT NULL,
      expira_en TEXT NOT NULL,
      revocada_en TEXT NULL,
      FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE CASCADE
    );

    CREATE TABLE oauth_estado (
      estado TEXT PRIMARY KEY NOT NULL CHECK (length(trim(estado)) > 0),
      nonce TEXT NOT NULL,
      creado_en TEXT NOT NULL,
      expira_en TEXT NOT NULL,
      consumido_en TEXT NULL
    );

    CREATE INDEX idx_paralelo_docente_id ON paralelo(docente_id);
    CREATE INDEX idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);
    CREATE INDEX idx_sesion_docente_id ON sesion(docente_id);
    CREATE INDEX idx_sesion_expira_en ON sesion(expira_en);
  `);

  db.prepare(
    'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES (?, ?, ?)',
  ).run('001', 'oferta_academica_y_sesiones', '2026-02-01T08:00:00.000Z');
  db.prepare(
    'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES (?, ?, ?)',
  ).run('002', 'claves_no_nulas_y_formato_uuid', '2026-02-02T08:00:00.000Z');

  db.prepare(
    `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
     VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
  ).run(
    LEGACY_002_UPPER_IDS.docenteId,
    LEGACY_002_UPPER_IDS.docenteEmail,
    'Docente Base 002',
    '2026-02-02T08:00:00.000Z',
  );
  db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
    LEGACY_002_UPPER_IDS.materiaId,
    'MAT-101',
    'Cálculo I',
  );
  db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
    LEGACY_002_UPPER_IDS.semestreId,
    '1-2026',
  );
  db.prepare(
    `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    LEGACY_002_UPPER_IDS.paraleloA,
    LEGACY_002_UPPER_IDS.materiaId,
    LEGACY_002_UPPER_IDS.semestreId,
    LEGACY_002_UPPER_IDS.docenteId,
    'Paralelo A',
  );
  db.prepare(
    `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    LEGACY_002_UPPER_IDS.paraleloB,
    LEGACY_002_UPPER_IDS.materiaId,
    LEGACY_002_UPPER_IDS.semestreId,
    LEGACY_002_UPPER_IDS.docenteId,
    'Paralelo B',
  );
  db.prepare(
    `INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
     VALUES (?, ?, ?, ?, ?, NULL)`,
  ).run(
    LEGACY_002_UPPER_IDS.sesionId,
    'hash-sesion-legacy-002',
    LEGACY_002_UPPER_IDS.docenteId,
    '2026-02-02T08:00:00.000Z',
    '2026-12-31T23:59:59.000Z',
  );
}
