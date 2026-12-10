import type Database from 'better-sqlite3';
import { PROCESS_BOOKLET_JOB_TYPE } from '../application/types/booklets.types.js';

export const TERMINAL_REFERENCE_FAILURE_MESSAGE =
  'La solucion de referencia no pudo completarse y el cuadernillo requiere revision docente.';

export function resumeBookletsForReference(
  db: Database.Database,
  examId: string,
  status: 'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA',
  nowIso: string,
): void {
  if (
    !db
      .prepare("SELECT 1 FROM migraciones_aplicadas WHERE version = '010'")
      .get()
  )
    return;
  const list = status === 'LISTA';
  const code = list ? null : 'REFERENCIA_INCOMPLETA';
  const message = list
    ? null
    : status === 'FALLIDA'
      ? TERMINAL_REFERENCE_FAILURE_MESSAGE
      : 'La solución de referencia del examen requiere revisión docente.';

  db.prepare(
    `
    UPDATE trabajo_cola SET estado = ?, intentos = 0, disponible_en = ?, actualizado_en = ?,
      lease_token = NULL, lease_expira_en = NULL, ultimo_error_codigo = ?
    WHERE tipo = ? AND estado = 'COMPLETADO' AND recurso_id IN (
      SELECT id FROM cuadernillo WHERE examen_id = ? AND estado = 'ESPERA_REFERENCIA'
    )
  `,
  ).run(
    list ? 'EN_COLA' : 'REQUIERE_REVISION',
    nowIso,
    nowIso,
    code,
    PROCESS_BOOKLET_JOB_TYPE,
    examId,
  );
  db.prepare(
    `
    UPDATE cuadernillo SET estado = ?, incidencia_codigo = ?, incidencia_mensaje = ?,
      incidencia_reintentable = 0, actualizado_en = ?
    WHERE examen_id = ? AND estado = 'ESPERA_REFERENCIA'
  `,
  ).run(
    list ? 'COMPARANDO' : 'REQUIERE_REVISION',
    code,
    message,
    nowIso,
    examId,
  );
}
