import { Injectable } from '@nestjs/common';
import type { SqlConnection } from '../../../database/sql-connection.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import {
  ReportDatabaseUnavailableError,
  type ReportStatus,
  type ReportLocator,
  type ReportsRepositoryPort,
  type ReportReservation,
} from '../application/ports/reports-repository.port.js';

interface ReportRow {
  estado: string;
  version: number;
  informeDisponible: boolean;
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
        SELECT c.estado, c.version, c.informe_disponible AS "informeDisponible",
               o.clave_almacenamiento AS "storageKey", o.tamano_bytes AS "sizeBytes"
        FROM cuadernillo c
        JOIN examen e ON e.id = c.examen_id
        JOIN paralelo p ON p.id = e.paralelo_id
        JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
        LEFT JOIN informe_cuadernillo inf ON inf.cuadernillo_id = c.id
        LEFT JOIN objeto_privado o ON o.id = inf.objeto_id
          AND o.estado = 'CONFIRMADO' AND o.mime_type = 'application/pdf'
        WHERE c.id = @bookletId AND e.id = @examId
          AND p.id = @sectionId AND p.docente_id = @teacherId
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
    if (row.estado !== 'LISTO') return { status: 'pending' };
    if (
      !row.informeDisponible ||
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
 * the booklet and its job. A later failure rolls back this link.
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
      AND mime_type = 'application/pdf' AND reserva_expira_en > @nowIso
      AND clave_almacenamiento = 'informes/' || @bookletId || '/' || @objectId || '.pdf'
      AND EXISTS (
        SELECT 1 FROM cuadernillo WHERE id = @bookletId AND estado = 'GENERANDO_PDF'
      )
      AND NOT EXISTS (
        SELECT 1 FROM informe_cuadernillo WHERE cuadernillo_id = @bookletId
      )
  `,
    )
    .run(params);
  if (confirmed.changes === 0) return false;

  await db.prepare(
    `
    INSERT INTO informe_cuadernillo (cuadernillo_id, objeto_id, creado_en)
    VALUES (@bookletId, @objectId, @nowIso)
  `,
  ).run(params);
  return true;
}
