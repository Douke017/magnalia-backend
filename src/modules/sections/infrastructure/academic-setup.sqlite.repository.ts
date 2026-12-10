import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../../../common/constants/app.constants.js';
import { normalizeComparisonKey } from '../../../common/validation/academic-normalization.js';
import {
  DatabaseService,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type {
  CreateSectionRepoInput,
  IAcademicSetupRepository,
} from '../application/ports/academic-setup.port.js';
import {
  AcademicConflictError,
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
  vigente?: number;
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

@Injectable()
export class AcademicSetupSqliteRepository implements IAcademicSetupRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  listTerms(): CatalogTerm[] {
    const db = this.databaseService.getConnection();
    const rows = db
      .prepare('SELECT id, periodo, vigente FROM semestre')
      .all() as Array<{ id: string; periodo: string; vigente: number }>;

    return rows
      .slice()
      .sort((a, b) => {
        if (a.vigente !== b.vigente) {
          return b.vigente - a.vigente;
        }
        return comparePeriodDesc(a.periodo, b.periodo);
      })
      .map((row) => ({
        id: row.id,
        periodo: row.periodo,
        vigente: row.vigente === 1,
      }));
  }

  getOrCreateSection(input: CreateSectionRepoInput): SectionView {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      const term = db
        .prepare('SELECT id, periodo FROM semestre WHERE id = ? LIMIT 1')
        .get(input.termId) as TermRow | undefined;

      if (!term) {
        throw new AcademicResourceNotFoundError('Semestre no encontrado.');
      }

      const existingSubject = db
        .prepare(
          'SELECT id, codigo, nombre FROM materia WHERE codigo_norm = ? LIMIT 1',
        )
        .get(input.subjectCodeNorm) as SubjectExistingRow | undefined;

      let subjectId: string;
      let subjectCode: string;
      let subjectName: string;

      if (existingSubject) {
        if (
          normalizeComparisonKey(existingSubject.nombre) !==
          input.subjectNameNorm
        ) {
          throw new AcademicConflictError();
        }
        subjectId = existingSubject.id;
        subjectCode = existingSubject.codigo;
        subjectName = existingSubject.nombre;
      } else {
        subjectId = randomUUID();
        subjectCode = input.subjectCodeNorm;
        subjectName = input.cleanSubjectName;
        db.prepare(
          'INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)',
        ).run(subjectId, subjectCode, subjectName, input.subjectCodeNorm);
      }

      const existingSection = db
        .prepare(
          `
          SELECT id, docente_id, designacion
          FROM paralelo
          WHERE materia_id = ? AND semestre_id = ? AND designacion_norm = ?
          LIMIT 1
          `,
        )
        .get(subjectId, term.id, input.designationNorm) as
        | SectionExistingRow
        | undefined;

      let sectionId: string;
      let sectionDesignation: string;

      if (existingSection) {
        if (existingSection.docente_id !== input.teacherId) {
          throw new AcademicConflictError();
        }
        sectionId = existingSection.id;
        sectionDesignation = existingSection.designacion;
      } else {
        sectionId = randomUUID();
        sectionDesignation = input.cleanDesignation;
        db.prepare(
          `
          INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
          VALUES (?, ?, ?, ?, ?, ?)
          `,
        ).run(
          sectionId,
          subjectId,
          term.id,
          input.teacherId,
          sectionDesignation,
          input.designationNorm,
        );
      }

      return {
        id: sectionId,
        designacion: sectionDesignation,
        materia: {
          codigo: subjectCode,
          nombre: subjectName,
        },
        semestre: {
          periodo: term.periodo,
        },
      };
    });
  }

  verifySectionOwnership(teacherId: string, sectionId: string): boolean {
    const db = this.databaseService.getConnection();
    const found = db
      .prepare('SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1')
      .get(sectionId, teacherId);
    return found !== undefined;
  }

  private assertSectionOwnership(
    teacherId: string,
    sectionId: string,
  ): void {
    if (!this.verifySectionOwnership(teacherId, sectionId)) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }
  }

  listItems(teacherId: string, sectionId: string): CompetencyItemView[] {
    this.assertSectionOwnership(teacherId, sectionId);

    const db = this.databaseService.getConnection();
    const rows = db
      .prepare(
        `
        SELECT id, nombre
        FROM elemento_competencia
        WHERE paralelo_id = ?
        ORDER BY creado_en ASC, nombre_norm ASC
        `,
      )
      .all(sectionId) as ItemRow[];

    return rows.map((row) => ({
      id: row.id,
      nombre: row.nombre,
    }));
  }

  getOrCreateCompetencyItem(
    teacherId: string,
    sectionId: string,
    cleanName: string,
    nameNorm: string,
    maxItems: number,
  ): CompetencyItemView {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      this.assertSectionOwnership(teacherId, sectionId);

      const existing = db
        .prepare(
          `
          SELECT id, nombre
          FROM elemento_competencia
          WHERE paralelo_id = ? AND nombre_norm = ?
          LIMIT 1
          `,
        )
        .get(sectionId, nameNorm) as ItemRow | undefined;

      if (existing) {
        return {
          id: existing.id,
          nombre: existing.nombre,
        };
      }

      const countRow = db
        .prepare(
          'SELECT COUNT(*) AS total FROM elemento_competencia WHERE paralelo_id = ?',
        )
        .get(sectionId) as { total: number };
      if (countRow.total >= maxItems) {
        throw new AcademicConflictError(
          `Un paralelo admite como maximo ${maxItems} elementos de competencia.`,
        );
      }

      const id = randomUUID();
      db.prepare(
        `
        INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
        VALUES (?, ?, ?, ?, ?)
        `,
      ).run(id, sectionId, cleanName, nameNorm, new Date().toISOString());

      return {
        id,
        nombre: cleanName,
      };
    });
  }

  deleteItem(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): void {
    const db = this.databaseService.getConnection();

    runImmediateTransaction(db, () => {
      const owned = db
        .prepare(
          `
          SELECT e.id
          FROM elemento_competencia e
          INNER JOIN paralelo p ON p.id = e.paralelo_id
          WHERE e.id = ? AND e.paralelo_id = ? AND p.docente_id = ?
          LIMIT 1
          `,
        )
        .get(itemId, sectionId, teacherId);

      if (!owned) {
        throw new AcademicResourceNotFoundError(
          'Elemento de competencia no encontrado.',
        );
      }

      const hasExam = db
        .prepare('SELECT 1 FROM examen WHERE elemento_id = ? LIMIT 1')
        .get(itemId);

      if (hasExam) {
        throw new AcademicConflictError(
          'No se puede eliminar el elemento de competencia porque tiene examenes registrados.',
        );
      }

      db.prepare(
        'DELETE FROM elemento_competencia WHERE id = ? AND paralelo_id = ?',
      ).run(itemId, sectionId);
    });
  }

  listRoster(teacherId: string, sectionId: string): EnrollmentView[] {
    this.assertSectionOwnership(teacherId, sectionId);

    const db = this.databaseService.getConnection();
    const rows = db
      .prepare(
        `
        SELECT
          i.id AS id,
          p.nombre_completo AS nombre,
          p.correo_universitario AS correo
        FROM inscripcion i
        INNER JOIN persona p ON p.id = i.persona_id
        WHERE i.paralelo_id = ?
        ORDER BY p.nombre_completo COLLATE NOCASE ASC, p.correo_universitario COLLATE NOCASE ASC
        `,
      )
      .all(sectionId) as EnrollmentRow[];

    return rows.map((row) => ({
      id: row.id,
      nombre: row.nombre,
      correo: row.correo,
    }));
  }

  applyImportRoster(
    teacherId: string,
    sectionId: string,
    validRows: readonly ValidatedRosterRow[],
    previousErrors: readonly RosterRowError[],
  ): RosterImportOutcome {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      this.assertSectionOwnership(teacherId, sectionId);

      const findPersonByEmail = db.prepare(
        `
        SELECT id, nombre_completo, perfil_acceso
        FROM persona
        WHERE correo_universitario = ? COLLATE NOCASE
        LIMIT 1
        `,
      );

      const allErrors: RosterRowError[] = [...previousErrors];
      const resolvedPeople = new Map<string, PersonByEmailRow | null>();

      for (const row of validRows) {
        const person = findPersonByEmail.get(row.emailNorm) as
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
        `
        INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
        VALUES (?, ?, ?, NULL, ?, NULL, ?)
        `,
      );
      const insertEnrollment = db.prepare(
        `
        INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(paralelo_id, persona_id) DO NOTHING
        `,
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
          personId = randomUUID();
          insertPerson.run(
            personId,
            row.emailNorm,
            row.cleanName,
            ACCESS_ROLES.ESTUDIANTE,
            nowIso,
          );
        }

        const insertResult = insertEnrollment.run(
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
  }
}
