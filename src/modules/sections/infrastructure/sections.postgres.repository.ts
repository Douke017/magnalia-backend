import { Injectable } from '@nestjs/common';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type { ISectionsRepository } from '../application/ports/sections-repository.port.js';
import { AcademicDependencyUnavailableError } from '../application/types/academic-setup.types.js';
import type { SectionView } from '../application/types/section-view.js';

interface SectionJoinRow {
  id: string;
  designacion: string;
  materia_codigo: string;
  materia_nombre: string;
  semestre_periodo: string;
}

function mapRowToReading(row: SectionJoinRow): SectionView {
  return {
    id: row.id,
    designacion: row.designacion,
    materia: {
      codigo: row.materia_codigo,
      nombre: row.materia_nombre,
    },
    semestre: {
      periodo: row.semestre_periodo,
    },
  };
}

@Injectable()
export class SectionsPostgresRepository implements ISectionsRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async listByTeacher(teacherId: string): Promise<SectionView[]> {
    const db = this.databaseService.sql;
    try {
      const rows = (await db
        .prepare(
          `SELECT
             p.id AS id,
             p.designacion AS designacion,
             m.codigo AS materia_codigo,
             m.nombre AS materia_nombre,
             s.periodo AS semestre_periodo
           FROM paralelo p
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           INNER JOIN semestre s ON s.id = p.semestre_id
           WHERE dm.docente_id = ?
           ORDER BY s.periodo DESC, m.codigo ASC, p.designacion ASC`,
        )
        .all(teacherId)) as SectionJoinRow[];

      return rows.map(mapRowToReading);
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new AcademicDependencyUnavailableError();
      }
      throw error;
    }
  }

  async findByTeacherAndId(
    teacherId: string,
    sectionId: string,
  ): Promise<SectionView | null> {
    const db = this.databaseService.sql;
    try {
      const row = (await db
        .prepare(
          `SELECT
             p.id AS id,
             p.designacion AS designacion,
             m.codigo AS materia_codigo,
             m.nombre AS materia_nombre,
             s.periodo AS semestre_periodo
           FROM paralelo p
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           INNER JOIN semestre s ON s.id = p.semestre_id
           WHERE dm.docente_id = ? AND p.id = ?
           LIMIT 1`,
        )
        .get(teacherId, sectionId)) as SectionJoinRow | undefined;

      return row ? mapRowToReading(row) : null;
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new AcademicDependencyUnavailableError();
      }
      throw error;
    }
  }
}
