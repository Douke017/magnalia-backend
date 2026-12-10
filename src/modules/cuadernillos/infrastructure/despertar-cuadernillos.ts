import type Database from 'better-sqlite3';
import { TIPO_TRABAJO_PROCESAR_CUADERNILLO } from '../application/types/cuadernillos.types.js';

export const MENSAJE_REFERENCIA_FALLIDA_DEFINITIVA =
  'La solucion de referencia no pudo completarse y el cuadernillo requiere revision docente.';

export function despertarCuadernillosPorReferencia(
  db: Database.Database,
  examenId: string,
  estado: 'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA',
  ahoraIso: string,
): void {
  if (
    !db
      .prepare("SELECT 1 FROM migraciones_aplicadas WHERE version = '010'")
      .get()
  )
    return;
  const lista = estado === 'LISTA';
  const codigo = lista ? null : 'REFERENCIA_INCOMPLETA';
  const mensaje = lista
    ? null
    : estado === 'FALLIDA'
      ? MENSAJE_REFERENCIA_FALLIDA_DEFINITIVA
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
    lista ? 'EN_COLA' : 'REQUIERE_REVISION',
    ahoraIso,
    ahoraIso,
    codigo,
    TIPO_TRABAJO_PROCESAR_CUADERNILLO,
    examenId,
  );
  db.prepare(
    `
    UPDATE cuadernillo SET estado = ?, incidencia_codigo = ?, incidencia_mensaje = ?,
      incidencia_reintentable = 0, actualizado_en = ?
    WHERE examen_id = ? AND estado = 'ESPERA_REFERENCIA'
  `,
  ).run(
    lista ? 'COMPARANDO' : 'REQUIERE_REVISION',
    codigo,
    mensaje,
    ahoraIso,
    examenId,
  );
}
