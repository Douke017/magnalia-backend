import type Database from 'better-sqlite3';
import {
  normalizeComparisonKey,
  normalizeSubjectCode,
} from '../../common/validation/academic-normalization.js';
import type { Migration } from './001_academic_offer_and_sessions.js';

const LOWER_HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${LOWER_HEX.repeat(8)}-${LOWER_HEX.repeat(4)}-[1-8]${LOWER_HEX.repeat(3)}-[89ab]${LOWER_HEX.repeat(3)}-${LOWER_HEX.repeat(12)}`;

interface SubjectRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface SectionRow {
  id: string;
  materia_id: string;
  semestre_id: string;
  docente_id: string;
  designacion: string;
}

function assertNormalizedKeysSafe(
  subjects: readonly SubjectRow[],
  sections: readonly SectionRow[],
): void {
  const problems: string[] = [];

  const emptySubjectIds: string[] = [];
  const seenCodes = new Set<string>();
  let subjectCollisions = 0;
  for (const row of subjects) {
    const norm = normalizeSubjectCode(row.codigo);
    if (norm.length === 0) {
      emptySubjectIds.push(row.id);
      continue;
    }
    if (seenCodes.has(norm)) {
      subjectCollisions += 1;
    } else {
      seenCodes.add(norm);
    }
  }
  if (emptySubjectIds.length > 0) {
    problems.push(
      `materia (${emptySubjectIds.length} fila(s) con codigo vacio al normalizar: ${emptySubjectIds.join(', ')})`,
    );
  }
  if (subjectCollisions > 0) {
    problems.push(
      `materia (${subjectCollisions} colision(es) de codigo al normalizar)`,
    );
  }

  const emptySectionIds: string[] = [];
  const seenSections = new Set<string>();
  let sectionCollisions = 0;
  for (const row of sections) {
    const normDesignation = normalizeComparisonKey(row.designacion);
    if (normDesignation.length === 0) {
      emptySectionIds.push(row.id);
      continue;
    }
    const key = `${row.materia_id}|${row.semestre_id}|${normDesignation}`;
    if (seenSections.has(key)) {
      sectionCollisions += 1;
    } else {
      seenSections.add(key);
    }
  }
  if (emptySectionIds.length > 0) {
    problems.push(
      `paralelo (${emptySectionIds.length} fila(s) con designacion vacia al normalizar: ${emptySectionIds.join(', ')})`,
    );
  }
  if (sectionCollisions > 0) {
    problems.push(
      `paralelo (${sectionCollisions} colision(es) de designacion al normalizar)`,
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Migracion 004 abortada por registros incompatibles al normalizar: ${problems.join('; ')}.`,
    );
  }
}

export const migration004AcademicSetupAndRoster: Migration = {
  version: '004',
  name: 'base_academica_y_nomina',
  requiresForeignKeysOff: true,
  up(db: Database.Database): void {
    const existingSubjects = db
      .prepare('SELECT id, codigo, nombre FROM materia')
      .all() as SubjectRow[];
    const existingSections = db
      .prepare(
        'SELECT id, materia_id, semestre_id, docente_id, designacion FROM paralelo',
      )
      .all() as SectionRow[];

    assertNormalizedKeysSafe(existingSubjects, existingSections);

    db.exec(`
      CREATE TABLE materia_fase1 (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        codigo TEXT NOT NULL UNIQUE,
        nombre TEXT NOT NULL,
        codigo_norm TEXT NOT NULL UNIQUE CHECK (length(trim(codigo_norm)) > 0)
      );

      CREATE TABLE paralelo_fase1 (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        materia_id TEXT NOT NULL CHECK (length(materia_id) = 36 AND materia_id GLOB '${CANONICAL_UUID_GLOB}'),
        semestre_id TEXT NOT NULL CHECK (length(semestre_id) = 36 AND semestre_id GLOB '${CANONICAL_UUID_GLOB}'),
        docente_id TEXT NOT NULL CHECK (length(docente_id) = 36 AND docente_id GLOB '${CANONICAL_UUID_GLOB}'),
        designacion TEXT NOT NULL,
        designacion_norm TEXT NOT NULL CHECK (length(trim(designacion_norm)) > 0),
        FOREIGN KEY (materia_id) REFERENCES materia(id) ON DELETE RESTRICT,
        FOREIGN KEY (semestre_id) REFERENCES semestre(id) ON DELETE RESTRICT,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT,
        UNIQUE (materia_id, semestre_id, designacion),
        UNIQUE (materia_id, semestre_id, designacion_norm)
      );
    `);

    const insertSubject = db.prepare(
      'INSERT INTO materia_fase1 (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)',
    );
    for (const row of existingSubjects) {
      insertSubject.run(
        row.id,
        row.codigo,
        row.nombre,
        normalizeSubjectCode(row.codigo),
      );
    }

    const insertSection = db.prepare(
      `INSERT INTO paralelo_fase1 (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const row of existingSections) {
      insertSection.run(
        row.id,
        row.materia_id,
        row.semestre_id,
        row.docente_id,
        row.designacion,
        normalizeComparisonKey(row.designacion),
      );
    }

    db.exec(`
      DROP TABLE paralelo;
      DROP TABLE materia;

      ALTER TABLE materia_fase1 RENAME TO materia;
      ALTER TABLE paralelo_fase1 RENAME TO paralelo;

      CREATE INDEX idx_paralelo_docente_id ON paralelo(docente_id);
      CREATE INDEX idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);

      CREATE TABLE elemento_competencia (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        paralelo_id TEXT NOT NULL CHECK (length(paralelo_id) = 36 AND paralelo_id GLOB '${CANONICAL_UUID_GLOB}'),
        nombre TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
        nombre_norm TEXT NOT NULL CHECK (length(trim(nombre_norm)) > 0),
        creado_en TEXT NOT NULL,
        FOREIGN KEY (paralelo_id) REFERENCES paralelo(id) ON DELETE RESTRICT,
        UNIQUE (paralelo_id, nombre_norm)
      );

      CREATE TABLE inscripcion (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id GLOB '${CANONICAL_UUID_GLOB}'),
        paralelo_id TEXT NOT NULL CHECK (length(paralelo_id) = 36 AND paralelo_id GLOB '${CANONICAL_UUID_GLOB}'),
        persona_id TEXT NOT NULL CHECK (length(persona_id) = 36 AND persona_id GLOB '${CANONICAL_UUID_GLOB}'),
        creado_en TEXT NOT NULL,
        FOREIGN KEY (paralelo_id) REFERENCES paralelo(id) ON DELETE RESTRICT,
        FOREIGN KEY (persona_id) REFERENCES persona(id) ON DELETE RESTRICT,
        UNIQUE (paralelo_id, persona_id)
      );

      CREATE INDEX idx_inscripcion_persona_id
        ON inscripcion(persona_id);
    `);

    const fkViolations = db.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      throw new Error(
        `Migracion 004 abortada: se detectaron ${fkViolations.length} violaciones de clave foranea.`,
      );
    }
  },
};
