import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { IParalelosRepository } from '../application/ports/paralelos-repository.port.js';
import type { ParaleloLectura } from '../application/types/paralelo-lectura.js';

interface ParaleloJoinRow {
  id: string;
  designacion: string;
  materia_codigo: string;
  materia_nombre: string;
  semestre_periodo: string;
}

function mapRowToLectura(row: ParaleloJoinRow): ParaleloLectura {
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
export class ParalelosSqliteRepository implements IParalelosRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  listarPorDocente(docenteId: string): ParaleloLectura[] {
    const db = this.databaseService.getConnection();
    const rows = db
      .prepare(
        `
        SELECT
          p.id AS id,
          p.designacion AS designacion,
          m.codigo AS materia_codigo,
          m.nombre AS materia_nombre,
          s.periodo AS semestre_periodo
        FROM paralelo p
        INNER JOIN materia m ON m.id = p.materia_id
        INNER JOIN semestre s ON s.id = p.semestre_id
        WHERE p.docente_id = ?
        ORDER BY s.periodo DESC, m.codigo ASC, p.designacion ASC
        `,
      )
      .all(docenteId) as ParaleloJoinRow[];

    return rows.map(mapRowToLectura);
  }

  buscarPorDocenteEId(
    docenteId: string,
    paraleloId: string,
  ): ParaleloLectura | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `
        SELECT
          p.id AS id,
          p.designacion AS designacion,
          m.codigo AS materia_codigo,
          m.nombre AS materia_nombre,
          s.periodo AS semestre_periodo
        FROM paralelo p
        INNER JOIN materia m ON m.id = p.materia_id
        INNER JOIN semestre s ON s.id = p.semestre_id
        WHERE p.docente_id = ? AND p.id = ?
        LIMIT 1
        `,
      )
      .get(docenteId, paraleloId) as ParaleloJoinRow | undefined;

    return row ? mapRowToLectura(row) : null;
  }
}
