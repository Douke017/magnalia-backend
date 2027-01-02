import { randomUUID } from 'node:crypto';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../common/constants/app.constants.js';
import {
  normalizeComparisonKey,
  normalizeSubjectCode,
} from '../common/validation/academic-normalization.js';
import { assertValidUuid } from '../common/validation/uuid.js';
import type { SqlConnection } from './sql-connection.js';

export const DEFAULT_SUBJECT_RUBRIC_CRITERIA = [
  {
    groupCode: 'GENERAL',
    order: 1,
    name: 'Métodos admitidos',
    description:
      'El desarrollo aplica los métodos y teoremas autorizados en la asignatura para el elemento de competencia evaluado; el uso inequívoco de un método excluido invalida el procedimiento.',
  },
  {
    groupCode: 'GENERAL',
    order: 2,
    name: 'Validez y continuidad del desarrollo',
    description:
      'Cada transformación algebraica, analítica o matricial conserva equivalencia matemática respecto del paso previo, distinguiendo el primer desvío operativo o conceptual de sus consecuencias.',
  },
  {
    groupCode: 'GENERAL',
    order: 3,
    name: 'Cumplimiento íntegro de la consigna',
    description:
      'La conclusión responde a todas las condiciones solicitadas en el enunciado (dominio, restricciones o múltiples incógnitas); cuando falte evidencia decisiva, se solicita revisión docente.',
  },
] as const;

export async function ensureDefaultRubricCriteriaTx(
  db: SqlConnection,
  teacherSubjectId: string,
): Promise<void> {
  const existing = (await db
    .prepare<[string], { total: number }>(
      'SELECT COUNT(*) AS total FROM criterio_rubrica WHERE docente_materia_id = ?',
    )
    .get(teacherSubjectId)) ?? { total: 0 };
  if (existing.total > 0) {
    return;
  }

  const insertCriterion = db.prepare(`
    INSERT INTO criterio_rubrica (
      id, docente_materia_id, rubrica_objeto_id, grupo_codigo, orden, nombre, descripcion, activo
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, TRUE)
    ON CONFLICT ON CONSTRAINT uq_criterio_rubrica_version DO NOTHING
  `);

  for (const item of DEFAULT_SUBJECT_RUBRIC_CRITERIA) {
    await insertCriterion.run(
      randomUUID(),
      teacherSubjectId,
      item.groupCode,
      item.order,
      item.name,
      item.description,
    );
  }
}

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
  vigente: boolean;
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
    assertValidUuid(section.termId, `paralelo[fila=${index + 1}].semestreId`);
    assertValidUuid(section.teacherId, `paralelo[fila=${index + 1}].docenteId`);
  });
}

async function reconcilePeople(
  db: SqlConnection,
  people: readonly PersonOfferInput[],
): Promise<void> {
  const findConflict = db.prepare<[string, string], ExistingPersonRow>(`
    SELECT id, correo_universitario, nombre_completo, perfil_acceso
    FROM persona
    WHERE id = ? OR lower(correo_universitario) = lower(?)
  `);
  const insert = db.prepare(`
    INSERT INTO persona (
      id, correo_universitario, nombre_completo, perfil_acceso, google_sub, creado_en
    ) VALUES (?, ?, ?, ?, NULL, ?)
  `);

  for (let index = 0; index < people.length; index++) {
    const p = people[index]!;
    const rowNumber = index + 1;
    const id = p.id.toLowerCase();
    const email = p.universityEmail.trim().toLowerCase();
    const matches = await findConflict.all(id, email);

    if (matches.length === 0) {
      await insert.run(id, email, p.fullName, p.accessRole, p.createdAt);
      continue;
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
      existing.perfil_acceso === p.accessRole;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'correo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('persona', rowNumber, reason);
    }
  }
}

async function reconcileSubjects(
  db: SqlConnection,
  subjects: readonly SubjectOfferInput[],
): Promise<void> {
  const findConflict = db.prepare<[string, string, string], ExistingSubjectRow>(`
    SELECT id, codigo, nombre
    FROM materia
    WHERE id = ? OR codigo = ? OR codigo_norm = ?
  `);
  const insert = db.prepare(`
    INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)
  `);

  for (let index = 0; index < subjects.length; index++) {
    const m = subjects[index]!;
    const rowNumber = index + 1;
    const id = m.id.toLowerCase();
    const codeNorm = normalizeSubjectCode(m.code);
    const matches = await findConflict.all(id, m.code, codeNorm);

    if (matches.length === 0) {
      await insert.run(id, m.code, m.name, codeNorm);
      continue;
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
  }
}

async function reconcileTerms(
  db: SqlConnection,
  terms: readonly TermOfferInput[],
): Promise<void> {
  const findConflict = db.prepare<[string, string], ExistingTermRow>(`
    SELECT id, periodo, vigente
    FROM semestre
    WHERE id = ? OR periodo = ?
  `);
  const insert = db.prepare(`
    INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, ?)
  `);
  const hasAnyCurrent = db.prepare(
    'SELECT 1 FROM semestre WHERE vigente = TRUE LIMIT 1',
  );

  for (let index = 0; index < terms.length; index++) {
    const s = terms[index]!;
    const rowNumber = index + 1;
    const id = s.id.toLowerCase();
    const matches = await findConflict.all(id, s.period);

    if (matches.length === 0) {
      const wantsCurrent =
        s.current === true ||
        (s.current === undefined &&
          terms.length === 1 &&
          (await hasAnyCurrent.get()) === undefined);
      if (wantsCurrent) {
        await db.prepare('UPDATE semestre SET vigente = FALSE WHERE vigente = TRUE').run();
      }
      await insert.run(id, s.period, wantsCurrent);
      continue;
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

    if (s.current === true && !existing.vigente) {
      await db.prepare('UPDATE semestre SET vigente = FALSE WHERE vigente = TRUE').run();
      await db.prepare('UPDATE semestre SET vigente = TRUE WHERE id = ?').run(id);
    }
  }
}

async function reconcileSections(
  db: SqlConnection,
  sections: readonly SectionOfferInput[],
): Promise<void> {
  const findOwner = db.prepare<[string], { perfil_acceso: AccessRole }>(`
    SELECT perfil_acceso
    FROM persona
    WHERE id = ?
    LIMIT 1
  `);
  const insertTeacherSubject = db.prepare(`
    INSERT INTO docente_materia (id, docente_id, materia_id, creado_en, actualizado_en)
    VALUES (?, ?, ?, NOW(), NOW())
    ON CONFLICT (docente_id, materia_id) DO NOTHING
  `);
  const findTeacherSubject = db.prepare<[string, string], { id: string }>(`
    SELECT id
    FROM docente_materia
    WHERE docente_id = ? AND materia_id = ?
    FOR UPDATE
  `);
  const findConflict = db.prepare<
    [string, string, string, string, string],
    ExistingSectionRow
  >(`
    SELECT
      p.id,
      dm.materia_id,
      p.semestre_id,
      dm.docente_id,
      p.designacion
    FROM paralelo p
    INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
    WHERE p.id = ?
      OR (dm.materia_id = ? AND p.semestre_id = ? AND (p.designacion = ? OR p.designacion_norm = ?))
  `);
  const insert = db.prepare(`
    INSERT INTO paralelo (id, docente_materia_id, semestre_id, designacion, designacion_norm, creado_en)
    VALUES (?, ?, ?, ?, ?, NOW())
  `);

  for (let index = 0; index < sections.length; index++) {
    const par = sections[index]!;
    const rowNumber = index + 1;
    const id = par.id.toLowerCase();
    const subjectId = par.subjectId.toLowerCase();
    const termId = par.termId.toLowerCase();
    const teacherId = par.teacherId.toLowerCase();

    const owner = await findOwner.get(teacherId);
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

    await insertTeacherSubject.run(randomUUID(), teacherId, subjectId);
    const teacherSubject = await findTeacherSubject.get(teacherId, subjectId);
    if (!teacherSubject) {
      throw new Error('Failed to provision docente_materia row.');
    }
    await ensureDefaultRubricCriteriaTx(db, teacherSubject.id);

    const designationNorm = normalizeComparisonKey(par.designation);
    const matches = await findConflict.all(
      id,
      subjectId,
      termId,
      par.designation,
      designationNorm,
    );

    if (matches.length === 0) {
      await insert.run(
        id,
        teacherSubject.id,
        termId,
        par.designation,
        designationNorm,
      );
      continue;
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
  }
}

export async function loadAcademicOffer(
  db: SqlConnection,
  dataset: AcademicOfferDataset,
): Promise<SeedSummary> {
  validateDatasetUuids(dataset);

  const runWork = async () => {
    await reconcilePeople(db, dataset.people);
    await reconcileSubjects(db, dataset.subjects);
    await reconcileTerms(db, dataset.terms);
    await reconcileSections(db, dataset.sections);
  };

  if (db.inTransaction) {
    await runWork();
  } else {
    await db.transaction(runWork);
  }

  const count = async (table: string): Promise<number> => {
    const row = await db
      .prepare<[], { total: number }>(`SELECT COUNT(*) AS total FROM ${table}`)
      .get();
    return row?.total ?? 0;
  };

  return {
    people: await count('persona'),
    subjects: await count('materia'),
    terms: await count('semestre'),
    sections: await count('paralelo'),
  };
}
