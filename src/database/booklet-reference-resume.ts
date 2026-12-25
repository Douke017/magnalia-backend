import type { SqlConnection } from './sql-connection.js';

const PROCESS_BOOKLET_JOB_TYPE = 'PROCESAR_CUADERNILLO';

export const TERMINAL_REFERENCE_FAILURE_MESSAGE =
  'La solucion de referencia no pudo completarse y el cuadernillo requiere revision docente.';

export async function resumeBookletsForReference(
  db: SqlConnection,
  examId: string,
  status: 'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA',
  nowIso: string,
): Promise<void> {
  const ready = status === 'LISTA';
  const nextJobStatus = ready ? 'EN_COLA' : 'REQUIERE_REVISION';
  const code = ready ? null : 'REFERENCIA_INCOMPLETA';
  const message = ready
    ? null
    : status === 'FALLIDA'
      ? TERMINAL_REFERENCE_FAILURE_MESSAGE
      : 'La solución de referencia del examen requiere revisión docente.';

  await db
    .prepare(
      `
      UPDATE trabajo_cola
      SET estado = ?,
          etapa_cuadernillo = CASE WHEN ? = 'EN_COLA' THEN 'COMPARANDO' ELSE etapa_cuadernillo END,
          intentos = 0,
          disponible_en = ?,
          actualizado_en = ?,
          lease_token = NULL,
          lease_expira_en = NULL,
          ultimo_error_codigo = ?
      WHERE tipo = ?
        AND estado = 'COMPLETADO'
        AND cuadernillo_id IN (
          SELECT id FROM cuadernillo WHERE examen_id = ? AND estado = 'ESPERA_REFERENCIA'
        )
    `,
    )
    .run(
      nextJobStatus,
      nextJobStatus,
      nowIso,
      nowIso,
      code,
      PROCESS_BOOKLET_JOB_TYPE,
      examId,
    );

  await db
    .prepare(
      `
      UPDATE cuadernillo
      SET estado = ?,
          incidencia_codigo = ?,
          incidencia_mensaje = ?,
          incidencia_reintentable = FALSE,
          actualizado_en = ?
      WHERE examen_id = ? AND estado = 'ESPERA_REFERENCIA'
    `,
    )
    .run(
      ready ? 'COMPARANDO' : 'REQUIERE_REVISION',
      code,
      message,
      nowIso,
      examId,
    );
}
