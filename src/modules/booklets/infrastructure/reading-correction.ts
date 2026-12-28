import { editableBooklet } from './booklet-review.sql.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import { requireProcessingTerm } from '../../../database/processing-term.js';
import { isScoreValue } from '../../../common/validation/score-precision.js';
import {
  BookletNotFoundError,
  InvalidBookletRequestError,
  ReadingConflictError,
  type BookletSummary,
  type ReadingCorrection,
} from '../application/types/booklets.types.js';

export async function correctStoredReading(
  db: SqlConnection,
  teacher: string,
  section: string,
  exam: string,
  booklet: string,
  change: ReadingCorrection,
): Promise<BookletSummary> {
  return db.transaction(async () => {
    const current = await db
      .prepare<
        [string, string, string, string],
        {
          inscripcion_id: string;
          version: number;
          actualizado_en: string;
          informe_objeto_id: string | null;
          editable: boolean;
        }
      >(
        `SELECT c.inscripcion_id,c.version,c.actualizado_en,c.informe_objeto_id,
         ${editableBooklet} AS editable
       FROM cuadernillo c JOIN examen ex ON ex.id=c.examen_id
       JOIN paralelo p ON p.id=ex.paralelo_id JOIN docente_materia dm ON dm.id=p.docente_materia_id
       WHERE c.id=? AND ex.id=? AND p.id=? AND dm.docente_id=? FOR UPDATE OF c,ex`,
      )
      .get(booklet, exam, section, teacher);
    if (!current) throw new BookletNotFoundError();
    await requireProcessingTerm(db, { examId: exam }, true);
    if (
      !current.editable ||
      !current.informe_objeto_id ||
      Date.parse(current.actualizado_en) !==
        Date.parse(change.actualizadoEnBase)
    )
      throw new ReadingConflictError();

    const { lectura, puntaje } = change;
    if (!lectura && !puntaje) {
      throw new InvalidBookletRequestError(
        'Indica la expresión o el puntaje que quieres guardar.',
      );
    }
    const now = new Date().toISOString();
    if (lectura) {
      const step = await db
        .prepare<[string, string], { ejercicio_id: string | null }>(
          `SELECT v.ejercicio_id
         FROM paso_desarrollo pd
         LEFT JOIN valoracion_ejercicio v ON v.cuadernillo_id=pd.cuadernillo_id AND v.ejercicio_id=pd.ejercicio_id
         WHERE pd.id=? AND pd.cuadernillo_id=? FOR UPDATE OF pd`,
        )
        .get(lectura.pasoId, booklet);
      if (!step) throw new BookletNotFoundError();
      if (step.ejercicio_id !== (puntaje?.ejercicioId ?? null)) {
        throw new InvalidBookletRequestError(
          'Solo puedes revisar el puntaje del ejercicio al que pertenece este paso.',
        );
      }
      const latex = lectura.latex.trim();
      if (
        !latex ||
        latex.length > 4096 ||
        Array.from(latex).some(
          (char) =>
            char.charCodeAt(0) < 32 && !['\n', '\r', '\t'].includes(char),
        )
      ) {
        throw new InvalidBookletRequestError(
          'Escribe la expresión que figura en la hoja.',
        );
      }
      // Keep the original reading, exercise, label and every other step intact.
      const updated = await db
        .prepare(
          `UPDATE paso_desarrollo SET latex_corregido_docente=?, estado_paso='RECTIFICADO',
           detalle_verificacion=NULL, tipo_error_codigo=NULL, paso_origen_error_id=NULL,
           verificador_codigo=NULL, verificador_hash=NULL WHERE id=? AND cuadernillo_id=?`,
        )
        .run(latex, lectura.pasoId, booklet);
      if (updated.changes !== 1) throw new ReadingConflictError();
    }

    if (puntaje) {
      const { ejercicioId, puntos } = puntaje;
      const exercise = await db
        .prepare<[string, string, string], { puntaje_maximo: number | null }>(
          `SELECT j.puntaje_maximo FROM ejercicio j
         JOIN valoracion_ejercicio v ON v.ejercicio_id=j.id
         WHERE j.id=? AND j.examen_id=? AND v.cuadernillo_id=? FOR UPDATE OF v`,
        )
        .get(ejercicioId, exam, booklet);
      if (!exercise) throw new BookletNotFoundError();
      if (
        exercise.puntaje_maximo === null ||
        !isScoreValue(puntos) ||
        puntos > exercise.puntaje_maximo
      ) {
        throw new InvalidBookletRequestError(
          'El puntaje debe estar entre cero y el máximo del ejercicio.',
        );
      }
      const result = await db
        .prepare(
          `UPDATE valoracion_ejercicio SET
          accion_docente=CASE WHEN puntaje_propuesto IS NULL THEN 'RESUELTA_MANUAL'
            WHEN puntaje_propuesto=? THEN 'ACEPTADA' ELSE 'AJUSTADA' END,
          puntaje_final=?, decidido_en=?, motivo_docente=NULL
         WHERE ejercicio_id=? AND cuadernillo_id=?`,
        )
        .run(puntos, puntos, now, ejercicioId, booklet);
      if (result.changes !== 1) throw new ReadingConflictError();
      // A points-only decision must not change the reading or its visibility.
      if (lectura) {
        await db
          .prepare(
            `UPDATE paso_desarrollo SET detalle_verificacion=NULL, tipo_error_codigo=NULL
           WHERE cuadernillo_id=? AND ejercicio_id=? AND estado_paso<>'DUDA_LECTURA'`,
          )
          .run(booklet, ejercicioId);
      }
    }
    const job = await db
      .prepare(
        `UPDATE trabajo_cola SET estado='EN_COLA',etapa_cuadernillo='GENERANDO_PDF',
        intentos=0, disponible_en=?, actualizado_en=?, ultimo_error_codigo=NULL,lease_token=NULL,lease_expira_en=NULL
        WHERE tipo='PROCESAR_CUADERNILLO' AND referencia_entidad_id=? AND estado='COMPLETADO'`,
      )
      .run(now, now, booklet);
    if (job.changes !== 1) throw new ReadingConflictError();
    await db
      .prepare(
        `UPDATE cuadernillo SET estado_informe='PENDIENTE', informe_objeto_id=NULL,
      incidencia_codigo=NULL, incidencia_mensaje=NULL,incidencia_reintentable=FALSE, actualizado_en=? WHERE id=?`,
      )
      .run(now, booklet);
    await db
      .prepare(
        `UPDATE objeto_privado SET estado='PENDIENTE',reconciliacion_en=?,reserva_expira_en=?
      WHERE id=? AND proposito='INFORME_PDF' AND NOT EXISTS(SELECT 1 FROM envio_informe WHERE informe_objeto_id=objeto_privado.id)`,
      )
      .run(now, now, current.informe_objeto_id);
    return {
      id: booklet,
      inscripcionId: current.inscripcion_id,
      version: current.version,
      actualizadoEn: now,
      estado: 'GENERANDO_PDF' as const,
    };
  });
}
