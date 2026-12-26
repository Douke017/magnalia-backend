import { Injectable } from '@nestjs/common';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import {
  type BookletProcessState,
  type BookletReportState,
  projectBookletStatus,
} from '../../booklets/infrastructure/booklet-records.helpers.js';
import {
  ReportDatabaseUnavailableError,
  type ReportLocator,
  type ReportReservation,
  type ReportsRepositoryPort,
  type ReportStatus,
} from '../application/ports/reports-repository.port.js';

interface ReportRow {
  estadoProceso: BookletProcessState;
  estadoInforme: BookletReportState;
  version: number;
  storageKey: string | null;
  sizeBytes: number | null;
}

@Injectable()
export class ReportsPostgresRepository implements ReportsRepositoryPort {
  constructor(private readonly database: DatabaseService) {}

  async reserveObject(reservation: ReportReservation): Promise<void> {
    try {
      await this.database.sql
        .prepare(
          `
        INSERT INTO objeto_privado (
          id, proposito, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, reserva_expira_en
        ) VALUES (@id, 'INFORME_PDF', @storageKey, 'application/pdf', @sizeBytes, @sha256, 'PENDIENTE', @nowIso, @expiresAtIso)
      `,
        )
        .run(reservation);
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ReportDatabaseUnavailableError();
      }
      throw error;
    }
  }

  async findReport(ids: ReportLocator): Promise<ReportStatus | undefined> {
    let row: ReportRow | undefined;
    try {
      row = await this.database.sql
        .prepare<[ReportLocator], ReportRow>(
          `
        SELECT c.estado_proceso AS "estadoProceso",
               c.estado_informe AS "estadoInforme",
               c.version,
               o.clave_almacenamiento AS "storageKey",
               o.tamano_bytes AS "sizeBytes"
        FROM cuadernillo c
        JOIN examen e ON e.id = c.examen_id
        JOIN paralelo p ON p.id = e.paralelo_id
        JOIN docente_materia dm ON dm.id = p.docente_materia_id
        JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
        LEFT JOIN objeto_privado o ON o.id = c.informe_objeto_id
          AND o.estado = 'CONFIRMADO' AND o.mime_type = 'application/pdf'
        WHERE c.id = @bookletId AND e.id = @examId
          AND p.id = @sectionId AND dm.docente_id = @teacherId
      `,
        )
        .get(ids);
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ReportDatabaseUnavailableError();
      }
      throw error;
    }

    if (!row) return undefined;
    const status = projectBookletStatus(row.estadoProceso, row.estadoInforme);
    if (status !== 'LISTO') return { status: 'pending' };
    if (
      row.estadoInforme !== 'LISTO' ||
      row.storageKey === null ||
      row.sizeBytes === null ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1
    ) {
      return { status: 'inconsistent' };
    }
    return {
      status: 'available',
      storageKey: row.storageKey,
      sizeBytes: row.sizeBytes,
      version: row.version,
    };
  }
}

interface ConfirmReportParams {
  readonly bookletId: string;
  readonly objectId: string;
  readonly nowIso: string;
}

/**
 * Run in the immediate transaction that verifies the lease and finalizes
 * the booklet and its job. A later failure rolls back this confirmation.
 */
export async function confirmBookletReport(
  db: SqlConnection,
  params: ConfirmReportParams,
): Promise<boolean> {
  if (!db.inTransaction) {
    throw new Error(
      'La confirmación del informe requiere la transacción del cuadernillo.',
    );
  }

  const confirmed = await db
    .prepare(
      `
    UPDATE objeto_privado
    SET estado = 'CONFIRMADO', confirmado_en = @nowIso, reserva_expira_en = NULL
    WHERE id = @objectId AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL
      AND proposito = 'INFORME_PDF'
      AND mime_type = 'application/pdf' AND reserva_expira_en > @nowIso
      AND clave_almacenamiento = 'informes/' || @bookletId || '/' || @objectId || '.pdf'
      AND EXISTS (
        SELECT 1
        FROM cuadernillo
        WHERE id = @bookletId
          AND estado_proceso = 'POR_CONFIRMAR'
          AND estado_informe = 'PENDIENTE'
          AND informe_objeto_id IS NULL
      )
  `,
    )
    .run(params);
  return confirmed.changes === 1;
}
