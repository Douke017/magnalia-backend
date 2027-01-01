import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../../../common/constants/app.constants.js';
import { normalizeComparisonKey } from '../../../common/validation/academic-normalization.js';
import { ensureDefaultRubricCriteriaTx } from '../../../database/academic-offer.loader.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type {
  CreateSectionRepoInput,
  IAcademicSetupRepository,
} from '../application/ports/academic-setup.port.js';
import {
  AcademicConflictError,
  AcademicDependencyUnavailableError,
  InvalidRosterError,
  AcademicResourceNotFoundError,
  type CompetencyItemView,
  type RosterRowError,
  type ValidatedRosterRow,
  type EnrollmentView,
  type RosterImportOutcome,
  type CatalogTerm,
} from '../application/types/academic-setup.types.js';
import type { SectionView } from '../application/types/section-view.js';

interface TermRow {
  id: string;
  periodo: string;
  vigente?: boolean;
}

interface SubjectExistingRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface SectionExistingRow {
  id: string;
  docente_id: string;
  designacion: string;
}

interface ItemRow {
  id: string;
  nombre: string;
}

interface EnrollmentRow {
  id: string;
  nombre: string;
  correo: string;
}

interface PersonByEmailRow {
  id: string;
  nombre_completo: string;
  perfil_acceso: AccessRole;
}

function comparePeriodDesc(a: string, b: string): number {
  const parse = (period: string): { year: number; term: number } | null => {
    const match = /^(\d{1,2})\s*[-/]\s*(\d{4})$/.exec(period.trim());
    if (!match) {
      return null;
    }
    return {
      term: Number(match[1]),
      year: Number(match[2]),
    };
  };

  const pa = parse(a);
  const pb = parse(b);
  if (pa && pb) {
    if (pa.year !== pb.year) {
      return pb.year - pa.year;
    }
    if (pa.term !== pb.term) {
      return pb.term - pa.term;
    }
  }
  return b.localeCompare(a, 'es');
}

async function runWithAcademicDbTranslation<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isDatabaseTemporarilyUnavailable(error)) {
      throw new AcademicDependencyUnavailableError();
    }
    throw error;
  }
}

@Injectable()
export class AcademicSetupPostgresRepository implements IAcademicSetupRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async listTerms(): Promise<CatalogTerm[]> {
    return await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;
      const rows = (await db
        .prepare('SELECT id, periodo, vigente FROM semestre')
        .all()) as Array<{ id: string; periodo: string; vigente: boolean }>;

      return rows
        .slice()
        .sort((a, b) => {
          if (a.vigente !== b.vigente) {
            return Number(b.vigente) - Number(a.vigente);
          }
          return comparePeriodDesc(a.periodo, b.periodo);
        })
        .map((row) => ({
          id: row.id,
          periodo: row.periodo,
          vigente: Boolean(row.vigente),
        }));
    });
  }

  async getOrCreateSection(input: CreateSectionRepoInput): Promise<SectionView> {
    return await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;

      return await db.transaction(async () => {
        const term = (await db
          .prepare('SELECT id, periodo FROM semestre WHERE id = ? LIMIT 1')
          .get(input.termId)) as TermRow | undefined;

        if (!term) {
          throw new AcademicResourceNotFoundError('Semestre no encontrado.');
        }

        await db
          .prepare(
            `INSERT INTO materia (id, codigo, nombre, codigo_norm)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (codigo_norm) DO NOTHING`,
          )
          .run(
            randomUUID(),
            input.subjectCodeNorm,
            input.cleanSubjectName,
            input.subjectCodeNorm,
          );

        const subject = (await db
          .prepare(
            'SELECT id, codigo, nombre FROM materia WHERE codigo_norm = ? FOR UPDATE',
          )
          .get(input.subjectCodeNorm)) as SubjectExistingRow | undefined;

        if (
          !subject ||
          normalizeComparisonKey(subject.nombre) !== input.subjectNameNorm
        ) {
          throw new AcademicConflictError();
        }

        const nowIso = new Date().toISOString();
        await db
          .prepare(
            `INSERT INTO docente_materia (id, docente_id, materia_id, creado_en, actualizado_en)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (docente_id, materia_id) DO NOTHING`,
          )
          .run(randomUUID(), input.teacherId, subject.id, nowIso, nowIso);

        const teacherSubject = (await db
          .prepare(
            `SELECT id
             FROM docente_materia
             WHERE docente_id = ? AND materia_id = ?
             FOR UPDATE`,
          )
          .get(input.teacherId, subject.id)) as { id: string } | undefined;

        if (!teacherSubject) {
          throw new AcademicConflictError();
        }

        await ensureDefaultRubricCriteriaTx(db, teacherSubject.id);

        const existingAcrossTeachers = (await db
          .prepare(
            `SELECT p.id, dm.docente_id, p.designacion
             FROM paralelo p
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             WHERE dm.materia_id = ? AND p.semestre_id = ? AND p.designacion_norm = ?
             LIMIT 1`,
          )
          .get(subject.id, term.id, input.designationNorm)) as
          | SectionExistingRow
          | undefined;

        if (existingAcrossTeachers) {
          if (existingAcrossTeachers.docente_id !== input.teacherId) {
            throw new AcademicConflictError();
          }
          return {
            id: existingAcrossTeachers.id,
            designacion: existingAcrossTeachers.designacion,
            materia: {
              codigo: subject.codigo,
              nombre: subject.nombre,
            },
            semestre: {
              periodo: term.periodo,
            },
          };
        }

        await db
          .prepare(
            `INSERT INTO paralelo (id, docente_materia_id, semestre_id, designacion, designacion_norm, creado_en)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (docente_materia_id, semestre_id, designacion_norm) DO NOTHING`,
          )
          .run(
            randomUUID(),
            teacherSubject.id,
            term.id,
            input.cleanDesignation,
            input.designationNorm,
            nowIso,
          );

        const section = (await db
          .prepare(
            `SELECT p.id, dm.docente_id, p.designacion
             FROM paralelo p
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             WHERE p.docente_materia_id = ? AND p.semestre_id = ? AND p.designacion_norm = ?
             LIMIT 1`,
          )
          .get(teacherSubject.id, term.id, input.designationNorm)) as
          | SectionExistingRow
          | undefined;

        if (!section || section.docente_id !== input.teacherId) {
          throw new AcademicConflictError();
        }

        return {
          id: section.id,
          designacion: section.designacion,
          materia: {
            codigo: subject.codigo,
            nombre: subject.nombre,
          },
          semestre: {
            periodo: term.periodo,
          },
        };
      });
    });
  }

  async verifySectionOwnership(
    teacherId: string,
    sectionId: string,
  ): Promise<boolean> {
    return await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;
      const found = await db
        .prepare(
          `SELECT 1
           FROM paralelo p
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           WHERE p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(sectionId, teacherId);
      return found !== undefined;
    });
  }

  private async assertSectionOwnership(
    teacherId: string,
    sectionId: string,
  ): Promise<void> {
    if (!(await this.verifySectionOwnership(teacherId, sectionId))) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }
  }

  async listItems(
    teacherId: string,
    sectionId: string,
  ): Promise<CompetencyItemView[]> {
    return await runWithAcademicDbTranslation(async () => {
      await this.assertSectionOwnership(teacherId, sectionId);

      const db = this.databaseService.sql;
      const rows = (await db
        .prepare(
          `SELECT id, nombre
           FROM elemento_competencia
           WHERE paralelo_id = ?
           ORDER BY creado_en ASC, nombre_norm ASC`,
        )
        .all(sectionId)) as ItemRow[];

      return rows.map((row) => ({
        id: row.id,
        nombre: row.nombre,
      }));
    });
  }

  async getOrCreateCompetencyItem(
    teacherId: string,
    sectionId: string,
    cleanName: string,
    nameNorm: string,
    maxItems: number,
  ): Promise<CompetencyItemView> {
    return await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;

      return await db.transaction(async () => {
        await this.assertSectionOwnership(teacherId, sectionId);
        await db
          .prepare('SELECT id FROM paralelo WHERE id = ? FOR UPDATE')
          .get(sectionId);

        const existing = (await db
          .prepare(
            `SELECT id, nombre
             FROM elemento_competencia
             WHERE paralelo_id = ? AND nombre_norm = ?
             LIMIT 1`,
          )
          .get(sectionId, nameNorm)) as ItemRow | undefined;

        if (existing) {
          return {
            id: existing.id,
            nombre: existing.nombre,
          };
        }

        const countRow = (await db
          .prepare(
            'SELECT COUNT(*) AS total FROM elemento_competencia WHERE paralelo_id = ?',
          )
          .get(sectionId)) as { total: number };
        if (countRow.total >= maxItems) {
          throw new AcademicConflictError(
            `Un paralelo admite como maximo ${maxItems} elementos de competencia.`,
          );
        }

        const id = randomUUID();
        await db
          .prepare(
            `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(id, sectionId, cleanName, nameNorm, new Date().toISOString());

        return {
          id,
          nombre: cleanName,
        };
      });
    });
  }

  async deleteItem(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): Promise<void> {
    await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;

      await db.transaction(async () => {
        const owned = await db
          .prepare(
            `SELECT e.id
             FROM elemento_competencia e
             INNER JOIN paralelo p ON p.id = e.paralelo_id
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             WHERE e.id = ? AND e.paralelo_id = ? AND dm.docente_id = ?
             LIMIT 1`,
          )
          .get(itemId, sectionId, teacherId);

        if (!owned) {
          throw new AcademicResourceNotFoundError(
            'Elemento de competencia no encontrado.',
          );
        }

        const hasExam = await db
          .prepare('SELECT 1 FROM examen_elemento WHERE elemento_id = ? LIMIT 1')
          .get(itemId);

        if (hasExam) {
          throw new AcademicConflictError(
            'No se puede eliminar el elemento de competencia porque tiene examenes registrados.',
          );
        }

        await db
          .prepare(
            'DELETE FROM elemento_competencia WHERE id = ? AND paralelo_id = ?',
          )
          .run(itemId, sectionId);
      });
    });
  }

  removeEnrollment(teacherId: string, sectionId: string, enrollmentId: string): Promise<void> {
    return runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;
      await db.transaction(async () => {
        const row = await db.prepare<[string,string,string], {vigente:boolean}>(
          `SELECT s.vigente FROM inscripcion i
           JOIN paralelo p ON p.id = i.paralelo_id
           JOIN docente_materia dm ON dm.id = p.docente_materia_id
           JOIN semestre s ON s.id = p.semestre_id
           WHERE i.id = ? AND p.id = ? AND dm.docente_id = ?
           FOR UPDATE OF i FOR SHARE OF s`
        ).get(enrollmentId, sectionId, teacherId);
        if (!row) throw new AcademicResourceNotFoundError('Inscripción no encontrada.');
        if (!row.vigente) throw new AcademicConflictError('El semestre ya terminó.');
        const used = await db.prepare('SELECT 1 FROM cuadernillo WHERE inscripcion_id = ? LIMIT 1').get(enrollmentId);
        if (used) throw new AcademicConflictError('El estudiante tiene resoluciones en este paralelo.');
        await db.prepare('DELETE FROM inscripcion WHERE id = ?').run(enrollmentId);
      });
    });
  }

  async listRoster(
    teacherId: string,
    sectionId: string,
  ): Promise<EnrollmentView[]> {
    return await runWithAcademicDbTranslation(async () => {
      await this.assertSectionOwnership(teacherId, sectionId);

      const db = this.databaseService.sql;
      const rows = (await db
        .prepare(
          `SELECT
             i.id AS id,
             p.nombre_completo AS nombre,
             p.correo_universitario AS correo
           FROM inscripcion i
           INNER JOIN persona p ON p.id = i.persona_id
           WHERE i.paralelo_id = ?
           ORDER BY lower(p.nombre_completo) ASC, lower(p.correo_universitario) ASC`,
        )
        .all(sectionId)) as EnrollmentRow[];

      return rows.map((row) => ({
        id: row.id,
        nombre: row.nombre,
        correo: row.correo,
      }));
    });
  }

  async applyImportRoster(
    teacherId: string,
    sectionId: string,
    validRows: readonly ValidatedRosterRow[],
    previousErrors: readonly RosterRowError[],
  ): Promise<RosterImportOutcome> {
    return await runWithAcademicDbTranslation(async () => {
      const db = this.databaseService.sql;

      return await db.transaction(async () => {
        await this.assertSectionOwnership(teacherId, sectionId);
        await db
          .prepare('SELECT id FROM paralelo WHERE id = ? FOR UPDATE')
          .get(sectionId);

        const findPersonByEmail = db.prepare(
          `SELECT id, nombre_completo, perfil_acceso
           FROM persona
           WHERE lower(correo_universitario) = lower(?)
           LIMIT 1`,
        );

        const allErrors: RosterRowError[] = [...previousErrors];
        const resolvedPeople = new Map<string, PersonByEmailRow | null>();

        for (const row of validRows) {
          const person = (await findPersonByEmail.get(row.emailNorm)) as
            | PersonByEmailRow
            | undefined;
          if (!person) {
            resolvedPeople.set(row.emailNorm, null);
            continue;
          }

          if (
            person.perfil_acceso === ACCESS_ROLES.DOCENTE ||
            normalizeComparisonKey(person.nombre_completo) !== row.nameNorm
          ) {
            allErrors.push({
              fila: row.rowNumber,
              codigo: 'IDENTIDAD_EN_CONFLICTO',
            });
            continue;
          }

          resolvedPeople.set(row.emailNorm, person);
        }

        if (allErrors.length > 0) {
          allErrors.sort((a, b) => a.fila - b.fila);
          throw new InvalidRosterError(allErrors);
        }

        const insertPerson = db.prepare(
          `INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, google_sub, creado_en)
           VALUES (?, ?, ?, ?, NULL, ?)
           ON CONFLICT (lower(correo_universitario)) DO NOTHING`,
        );
        const insertEnrollment = db.prepare(
          `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(paralelo_id, persona_id) DO NOTHING`,
        );

        const nowIso = new Date().toISOString();
        let created = 0;
        let existing = 0;

        for (const row of validRows) {
          const existingPerson = resolvedPeople.get(row.emailNorm);
          let personId: string;

          if (existingPerson) {
            personId = existingPerson.id;
          } else {
            const candidateId = randomUUID();
            const inserted = await insertPerson.run(
              candidateId,
              row.emailNorm,
              row.cleanName,
              ACCESS_ROLES.ESTUDIANTE,
              nowIso,
            );
            if (inserted.changes === 1) {
              personId = candidateId;
            } else {
              const concurrentPerson = (await findPersonByEmail.get(
                row.emailNorm,
              )) as PersonByEmailRow | undefined;
              if (
                !concurrentPerson ||
                concurrentPerson.perfil_acceso === ACCESS_ROLES.DOCENTE ||
                normalizeComparisonKey(concurrentPerson.nombre_completo) !==
                  row.nameNorm
              ) {
                throw new InvalidRosterError([
                  { fila: row.rowNumber, codigo: 'IDENTIDAD_EN_CONFLICTO' },
                ]);
              }
              personId = concurrentPerson.id;
            }
          }

          const insertResult = await insertEnrollment.run(
            randomUUID(),
            sectionId,
            personId,
            nowIso,
          );
          if (insertResult.changes === 1) {
            created += 1;
          } else {
            existing += 1;
          }
        }

        return { creadas: created, existentes: existing };
      });
    });
  }
}
