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

// Archive exactly once in the editing transaction. Worker retries never write history.
async function invalidateAssessment(
  db: SqlConnection,
  booklet: string,
  exercise: string,
): Promise<void> {
  const archived = await db.prepare(
    `INSERT INTO historial_valoracion_ejercicio (
       cuadernillo_id, ejercicio_id, referencia_version, rubrica_objeto_id, estado_evaluacion,
       resultado_leido_latex, evidencia_pagina, evidencia_paso, evidencia_ejercicio,
       puntaje_propuesto, fundamento, accion_docente, puntaje_final, motivo_docente, decidido_en
     )
     SELECT v.cuadernillo_id, v.ejercicio_id, c.referencia_version_comparada, v.rubrica_objeto_id, v.estado_evaluacion,
            v.resultado_leido_latex, v.evidencia_pagina, v.evidencia_paso, v.evidencia_ejercicio,
            v.puntaje_propuesto, v.fundamento, v.accion_docente, v.puntaje_final, v.motivo_docente, v.decidido_en
     FROM valoracion_ejercicio v JOIN cuadernillo c ON c.id = v.cuadernillo_id
     WHERE v.cuadernillo_id = ? AND v.ejercicio_id = ?
     FOR UPDATE OF v`,
  ).run(booklet, exercise);
  if (archived.changes !== 1) throw new ReadingConflictError();

  const pending = await db.prepare(
    `UPDATE valoracion_ejercicio
     SET estado_evaluacion = 'PENDIENTE', puntaje_propuesto = NULL,
         rubrica_objeto_id = NULL,
         resultado_leido_latex = NULL, evidencia_pagina = NULL,
         evidencia_paso = NULL, evidencia_ejercicio = NULL,
         fundamento = 'Lectura corregida pendiente de comparación.',
         accion_docente = CASE WHEN puntaje_final IS NOT NULL THEN 'RESUELTA_MANUAL' END
     WHERE cuadernillo_id = ? AND ejercicio_id = ?`,
  ).run(booklet, exercise);
  if (pending.changes !== 1) throw new ReadingConflictError();
}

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
    let selectiveExerciseId: string | null = null;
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
      if (puntaje && step.ejercicio_id !== puntaje.ejercicioId) {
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
      selectiveExerciseId = step.ejercicio_id;
      if (selectiveExerciseId !== null) {
        await invalidateAssessment(db, booklet, selectiveExerciseId);
      }
      // Keep the original reading, region, exercise, label and every other step intact.
      const updated = await db
        .prepare(
          `UPDATE paso_desarrollo SET latex_corregido_docente=?, estado_paso='RECTIFICADO',
           detalle_verificacion=NULL, tipo_error_codigo=?, paso_origen_error_id=NULL,
           verificador_codigo=NULL, verificador_hash=NULL WHERE id=? AND cuadernillo_id=?`,
        )
        .run(
          latex,
          selectiveExerciseId !== null ? 'REVALIDACION_PENDIENTE' : null,
          lectura.pasoId,
          booklet,
        );
      if (updated.changes !== 1) throw new ReadingConflictError();
    }

    if (puntaje) {
      const { ejercicioId, puntos, comentarioDocente } = puntaje;
      const feedback = comentarioDocente?.trim() || null;
      if (feedback && (feedback.length > 1000 || feedback.includes('\0'))) {
        throw new InvalidBookletRequestError('Revisa el comentario. Admite hasta 1000 caracteres.');
      }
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
          puntaje_final=?, decidido_en=?,
          motivo_docente=CASE WHEN ?::boolean THEN ?::text ELSE motivo_docente END
         WHERE ejercicio_id=? AND cuadernillo_id=?`,
        )
        .run(puntos, puntos, now, comentarioDocente !== undefined, feedback, ejercicioId, booklet);
      if (result.changes !== 1) throw new ReadingConflictError();
    }

    const nextStage = selectiveExerciseId !== null ? 'COMPARANDO' : 'GENERANDO_PDF';
    const job = await db
      .prepare(
        `UPDATE trabajo_cola SET estado='EN_COLA',etapa_cuadernillo=?,
        intentos=0, disponible_en=?, actualizado_en=?, ultimo_error_codigo=NULL,lease_token=NULL,lease_expira_en=NULL
        WHERE tipo='PROCESAR_CUADERNILLO' AND referencia_entidad_id=? AND estado='COMPLETADO'`,
      )
      .run(nextStage, now, now, booklet);
    if (job.changes !== 1) throw new ReadingConflictError();
    if (selectiveExerciseId !== null) {
      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso='VERIFICANDO',
               estado_informe='SIN_GENERAR',
               puntaje_propuesto=NULL,
               informe_objeto_id=NULL,
               incidencia_codigo=NULL,
               incidencia_mensaje=NULL,
               incidencia_reintentable=FALSE,
               actualizado_en=?
           WHERE id=?`,
        )
        .run(now, booklet);
    } else {
      await db
        .prepare(
          `UPDATE cuadernillo SET estado_informe='PENDIENTE', informe_objeto_id=NULL,
        incidencia_codigo=NULL, incidencia_mensaje=NULL,incidencia_reintentable=FALSE, actualizado_en=? WHERE id=?`,
        )
        .run(now, booklet);
    }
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
      estado: nextStage,
    };
  });
}
