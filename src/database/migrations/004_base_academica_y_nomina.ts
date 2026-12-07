import type Database from 'better-sqlite3';
import {
  normalizeComparisonKey,
  normalizeMateriaCodigo,
} from '../../common/validation/academic-normalization.js';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

const LOWER_HEX = '[0-9a-f]';
const CANONICAL_UUID_GLOB = `${LOWER_HEX.repeat(8)}-${LOWER_HEX.repeat(4)}-[1-8]${LOWER_HEX.repeat(3)}-[89ab]${LOWER_HEX.repeat(3)}-${LOWER_HEX.repeat(12)}`;

interface MateriaRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface ParaleloRow {
  id: string;
  materia_id: string;
  semestre_id: string;
  docente_id: string;
  designacion: string;
}

function assertNormalizedKeysSafe(
  materias: readonly MateriaRow[],
  paralelos: readonly ParaleloRow[],
): void {
  const problems: string[] = [];

  const emptyMateriaIds: string[] = [];
  const seenCodigos = new Set<string>();
  let materiaCollisions = 0;
  for (const row of materias) {
    const norm = normalizeMateriaCodigo(row.codigo);
    if (norm.length === 0) {
      emptyMateriaIds.push(row.id);
      continue;
    }
    if (seenCodigos.has(norm)) {
      materiaCollisions += 1;
    } else {
      seenCodigos.add(norm);
    }
  }
  if (emptyMateriaIds.length > 0) {
    problems.push(
      `materia (${emptyMateriaIds.length} fila(s) con codigo vacio al normalizar: ${emptyMateriaIds.join(', ')})`,
    );
  }
  if (materiaCollisions > 0) {
    problems.push(
      `materia (${materiaCollisions} colision(es) de codigo al normalizar)`,
    );
  }

  const emptyParaleloIds: string[] = [];
  const seenParalelos = new Set<string>();
  let paraleloCollisions = 0;
  for (const row of paralelos) {
    const normDesignacion = normalizeComparisonKey(row.designacion);
    if (normDesignacion.length === 0) {
      emptyParaleloIds.push(row.id);
      continue;
    }
    const key = `${row.materia_id}|${row.semestre_id}|${normDesignacion}`;
    if (seenParalelos.has(key)) {
      paraleloCollisions += 1;
    } else {
      seenParalelos.add(key);
    }
  }
  if (emptyParaleloIds.length > 0) {
    problems.push(
      `paralelo (${emptyParaleloIds.length} fila(s) con designacion vacia al normalizar: ${emptyParaleloIds.join(', ')})`,
    );
  }
  if (paraleloCollisions > 0) {
    problems.push(
      `paralelo (${paraleloCollisions} colision(es) de designacion al normalizar)`,
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Migracion 004 abortada por registros incompatibles al normalizar: ${problems.join('; ')}.`,
    );
  }
}

export const migration004BaseAcademicaYNomina: Migration = {
  version: '004',
  name: 'base_academica_y_nomina',
  requiresForeignKeysOff: true,
  up(db: Database.Database): void {
    const existingMaterias = db
      .prepare('SELECT id, codigo, nombre FROM materia')
      .all() as MateriaRow[];
    const existingParalelos = db
      .prepare(
        'SELECT id, materia_id, semestre_id, docente_id, designacion FROM paralelo',
      )
      .all() as ParaleloRow[];

    assertNormalizedKeysSafe(existingMaterias, existingParalelos);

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

    const insertMateria = db.prepare(
      'INSERT INTO materia_fase1 (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)',
    );
    for (const row of existingMaterias) {
      insertMateria.run(
        row.id,
        row.codigo,
        row.nombre,
        normalizeMateriaCodigo(row.codigo),
      );
    }

    const insertParalelo = db.prepare(
      `INSERT INTO paralelo_fase1 (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const row of existingParalelos) {
      insertParalelo.run(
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
