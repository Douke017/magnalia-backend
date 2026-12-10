import type Database from 'better-sqlite3';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../common/constants/app.constants.js';
import {
  normalizeComparisonKey,
  normalizeSubjectCode,
} from '../common/validation/academic-normalization.js';
import { assertValidUuid } from '../common/validation/uuid.js';

export type AcademicOfferConflictEntity =
  | 'persona'
  | 'materia'
  | 'semestre'
  | 'paralelo';

export type AcademicOfferConflictReason =
  | 'correo_en_conflicto_con_otro_id'
  | 'id_existente_con_datos_distintos'
  | 'multiples_registros_en_conflicto'
  | 'codigo_en_conflicto_con_otro_id'
  | 'periodo_en_conflicto_con_otro_id'
  | 'designacion_en_conflicto_con_otro_id'
  | 'titular_inexistente'
  | 'titular_sin_perfil_docente';

export class AcademicOfferConflictError extends Error {
  readonly entity: AcademicOfferConflictEntity;
  readonly rowNumber: number;
  readonly reasonCode: AcademicOfferConflictReason;

  constructor(
    entity: AcademicOfferConflictEntity,
    rowNumber: number,
    reasonCode: AcademicOfferConflictReason,
  ) {
    super(
      `Conflicto al cargar oferta academica: entidad=${entity}, fila=${rowNumber}, motivo=${reasonCode}.`,
    );
    this.name = 'AcademicOfferConflictError';
    this.entity = entity;
    this.rowNumber = rowNumber;
    this.reasonCode = reasonCode;
  }
}

export interface PersonOfferInput {
  readonly id: string;
  readonly universityEmail: string;
  readonly fullName: string;
  readonly ci: string | null;
  readonly accessRole: AccessRole;
  readonly createdAt: string;
}

export interface SubjectOfferInput {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface TermOfferInput {
  readonly id: string;
  readonly period: string;
  readonly current?: boolean;
}

export interface SectionOfferInput {
  readonly id: string;
  readonly subjectId: string;
  readonly termId: string;
  readonly teacherId: string;
  readonly designation: string;
}

export interface AcademicOfferDataset {
  readonly people: readonly PersonOfferInput[];
  readonly subjects: readonly SubjectOfferInput[];
  readonly terms: readonly TermOfferInput[];
  readonly sections: readonly SectionOfferInput[];
}

export interface SeedSummary {
  people: number;
  subjects: number;
  terms: number;
  sections: number;
}

interface ExistingPersonRow {
  id: string;
  correo_universitario: string;
  nombre_completo: string;
  ci: string | null;
  perfil_acceso: AccessRole;
}

interface ExistingSubjectRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface ExistingTermRow {
  id: string;
  periodo: string;
  vigente: number;
}

interface ExistingSectionRow {
  id: string;
  materia_id: string;
  semestre_id: string;
  docente_id: string;
  designacion: string;
}

function validateDatasetUuids(dataset: AcademicOfferDataset): void {
  dataset.people.forEach((person, index) => {
    assertValidUuid(person.id, `persona[fila=${index + 1}].id`);
  });
  dataset.subjects.forEach((subject, index) => {
    assertValidUuid(subject.id, `materia[fila=${index + 1}].id`);
  });
  dataset.terms.forEach((term, index) => {
    assertValidUuid(term.id, `semestre[fila=${index + 1}].id`);
  });
  dataset.sections.forEach((section, index) => {
    assertValidUuid(section.id, `paralelo[fila=${index + 1}].id`);
    assertValidUuid(section.subjectId, `paralelo[fila=${index + 1}].materiaId`);
    assertValidUuid(
      section.termId,
      `paralelo[fila=${index + 1}].semestreId`,
    );
    assertValidUuid(section.teacherId, `paralelo[fila=${index + 1}].docenteId`);
  });
}

function reconcilePeople(
  db: Database.Database,
  people: readonly PersonOfferInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, correo_universitario, nombre_completo, ci, perfil_acceso
    FROM persona
    WHERE id = ? OR correo_universitario = ?
  `);
  const insert = db.prepare(`
    INSERT INTO persona (
      id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en
    ) VALUES (?, ?, ?, ?, ?, NULL, ?)
  `);

  people.forEach((p, index) => {
    const rowNumber = index + 1;
    const id = p.id.toLowerCase();
    const email = p.universityEmail.trim().toLowerCase();
    const matches = findConflict.all(id, email) as ExistingPersonRow[];

    if (matches.length === 0) {
      insert.run(
        id,
        email,
        p.fullName,
        p.ci,
        p.accessRole,
        p.createdAt,
      );
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'persona',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      existing.correo_universitario.toLowerCase() === email &&
      existing.nombre_completo === p.fullName &&
      existing.ci === p.ci &&
      existing.perfil_acceso === p.accessRole;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'correo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('persona', rowNumber, reason);
    }
  });
}

function reconcileSubjects(
  db: Database.Database,
  subjects: readonly SubjectOfferInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, codigo, nombre
    FROM materia
    WHERE id = ? OR codigo = ? OR codigo_norm = ?
  `);
  const insert = db.prepare(`
    INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)
  `);

  subjects.forEach((m, index) => {
    const rowNumber = index + 1;
    const id = m.id.toLowerCase();
    const codeNorm = normalizeSubjectCode(m.code);
    const matches = findConflict.all(
      id,
      m.code,
      codeNorm,
    ) as ExistingSubjectRow[];

    if (matches.length === 0) {
      insert.run(id, m.code, m.name, codeNorm);
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'materia',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      normalizeSubjectCode(existing.codigo) === codeNorm &&
      normalizeComparisonKey(existing.nombre) ===
        normalizeComparisonKey(m.name);

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'codigo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('materia', rowNumber, reason);
    }
  });
}

function reconcileTerms(
  db: Database.Database,
  terms: readonly TermOfferInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, periodo, vigente
    FROM semestre
    WHERE id = ? OR periodo = ?
  `);
  const insert = db.prepare(`
    INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, ?)
  `);
  const hasAnyCurrent = db.prepare(
    'SELECT 1 FROM semestre WHERE vigente = 1 LIMIT 1',
  );

  terms.forEach((s, index) => {
    const rowNumber = index + 1;
    const id = s.id.toLowerCase();
    const matches = findConflict.all(id, s.period) as ExistingTermRow[];

    if (matches.length === 0) {
      const wantsCurrent =
        s.current === true ||
        (s.current === undefined &&
          terms.length === 1 &&
          hasAnyCurrent.get() === undefined);
      if (wantsCurrent) {
        db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      }
      insert.run(id, s.period, wantsCurrent ? 1 : 0);
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'semestre',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical = existing.id === id && existing.periodo === s.period;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'periodo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('semestre', rowNumber, reason);
    }

    if (s.current === true && existing.vigente !== 1) {
      db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      db.prepare('UPDATE semestre SET vigente = 1 WHERE id = ?').run(id);
    }
  });
}

function reconcileSections(
  db: Database.Database,
  sections: readonly SectionOfferInput[],
): void {
  const findOwner = db.prepare(`
    SELECT perfil_acceso
    FROM persona
    WHERE id = ?
    LIMIT 1
  `);
  const findConflict = db.prepare(`
    SELECT id, materia_id, semestre_id, docente_id, designacion
    FROM paralelo
    WHERE id = ? OR (materia_id = ? AND semestre_id = ? AND (designacion = ? OR designacion_norm = ?))
  `);
  const insert = db.prepare(`
    INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  sections.forEach((par, index) => {
    const rowNumber = index + 1;
    const id = par.id.toLowerCase();
    const subjectId = par.subjectId.toLowerCase();
    const termId = par.termId.toLowerCase();
    const teacherId = par.teacherId.toLowerCase();

    const owner = findOwner.get(teacherId) as
      | { perfil_acceso: AccessRole }
      | undefined;
    if (!owner) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'titular_inexistente',
      );
    }
    if (owner.perfil_acceso !== ACCESS_ROLES.DOCENTE) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'titular_sin_perfil_docente',
      );
    }

    const designationNorm = normalizeComparisonKey(par.designation);
    const matches = findConflict.all(
      id,
      subjectId,
      termId,
      par.designation,
      designationNorm,
    ) as ExistingSectionRow[];

    if (matches.length === 0) {
      insert.run(
        id,
        subjectId,
        termId,
        teacherId,
        par.designation,
        designationNorm,
      );
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      existing.materia_id === subjectId &&
      existing.semestre_id === termId &&
      existing.docente_id === teacherId &&
      normalizeComparisonKey(existing.designacion) === designationNorm;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'designacion_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('paralelo', rowNumber, reason);
    }
  });
}

export function loadAcademicOffer(
  db: Database.Database,
  dataset: AcademicOfferDataset,
): SeedSummary {
  validateDatasetUuids(dataset);

  const transaction = db.transaction(() => {
    reconcilePeople(db, dataset.people);
    reconcileSubjects(db, dataset.subjects);
    reconcileTerms(db, dataset.terms);
    reconcileSections(db, dataset.sections);
  });

  transaction();

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number })
      .total;

  return {
    people: count('persona'),
    subjects: count('materia'),
    terms: count('semestre'),
    sections: count('paralelo'),
  };
}
