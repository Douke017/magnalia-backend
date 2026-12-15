import {
  scoreFromUnits,
  scoreUnits,
} from '../../../common/validation/score-precision.js';
import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import type { PageStep } from '../application/ports/booklet-pipeline.port.js';
import type {
  Phase1Observation,
  ResultAssessment,
  ResultAssessmentItem,
  TranscribedStep,
} from '../application/types/booklets.types.js';

interface ObservationRow {
  ejercicio: string;
  pagina: number;
  paso: number;
  categoria: Phase1Observation['categoria'];
  detalle: string;
}

interface AssessmentItemRow {
  ejercicio_id: string;
  ejercicio: string;
  estado: ResultAssessmentItem['estado'];
  motivo: string;
  resultado_esperado: string | null;
  resultado_leido: string | null;
  puntaje_maximo: number | null;
  puntos: number | null;
  evidencia_pagina: number | null;
  evidencia_paso: number | null;
  evidencia_ejercicio: string | null;
}

export async function loadBookletTranscription(
  db: SqlConnection,
  bookletId: string,
): Promise<TranscribedStep[]> {
  const pages = await db
    .prepare<[string], { numero: number; pasos_json: string }>(
      `SELECT numero, pasos_json
       FROM cuadernillo_transcripcion_pagina
       WHERE cuadernillo_id = ?
       ORDER BY numero ASC`,
    )
    .all(bookletId);

  const lastByExercise = new Map<string, number>();
  return pages.flatMap(({ numero, pasos_json }) =>
    (JSON.parse(pasos_json) as PageStep[]).map((input) => {
      const { key } = exerciseIdentity(input.ejercicio);
      const step = (lastByExercise.get(key) ?? 0) + 1;
      lastByExercise.set(key, step);
      return { ...input, pagina: numero, paso: step };
    }),
  );
}

export async function loadBookletObservations(
  db: SqlConnection,
  bookletId: string,
): Promise<Phase1Observation[]> {
  const rows = await db
    .prepare<[string], ObservationRow>(
      `SELECT ejercicio, pagina, paso, categoria, detalle
       FROM cuadernillo_observacion
       WHERE cuadernillo_id = ?
       ORDER BY id ASC`,
    )
    .all(bookletId);
  return rows.map((row) => ({
    ejercicio: row.ejercicio,
    pagina: row.pagina,
    paso: row.paso,
    categoria: row.categoria,
    detalle: row.detalle,
  }));
}

export async function replaceBookletObservations(
  db: SqlConnection,
  bookletId: string,
  observations: readonly Phase1Observation[],
): Promise<void> {
  await db
    .prepare('DELETE FROM cuadernillo_observacion WHERE cuadernillo_id = ?')
    .run(bookletId);
  const insert = db.prepare(
    `INSERT INTO cuadernillo_observacion (
       cuadernillo_id, ejercicio, pagina, paso, categoria, detalle
     ) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const obs of observations) {
    await insert.run(
      bookletId,
      obs.ejercicio,
      obs.pagina,
      obs.paso,
      obs.categoria,
      obs.detalle,
    );
  }
}

export async function replaceBookletAssessmentItems(
  db: SqlConnection,
  bookletId: string,
  assessment: ResultAssessment,
): Promise<void> {
  await db
    .prepare('DELETE FROM cuadernillo_valoracion_item WHERE cuadernillo_id = ?')
    .run(bookletId);
  const insert = db.prepare(
    `INSERT INTO cuadernillo_valoracion_item (
       cuadernillo_id, ejercicio_id, orden, ejercicio, estado, motivo,
       resultado_esperado, resultado_leido, puntaje_maximo, puntos,
       evidencia_pagina, evidencia_paso, evidencia_ejercicio
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let index = 0; index < assessment.items.length; index++) {
    const item = assessment.items[index]!;
    await insert.run(
      bookletId,
      item.ejercicioId,
      index + 1,
      item.ejercicio,
      item.estado,
      item.motivo,
      item.resultadoEsperado,
      item.resultadoLeido,
      item.puntajeMaximo,
      item.puntos,
      item.evidencia?.pagina ?? null,
      item.evidencia?.paso ?? null,
      item.evidencia?.ejercicio ?? null,
    );
  }
}

export async function loadBookletAssessment(
  db: SqlConnection,
  input: {
    readonly bookletId: string;
    readonly referenceVersionId: string | null;
    readonly bookletVersion: number;
    readonly examMaximum: number | null;
  },
): Promise<ResultAssessment | null> {
  if (!input.referenceVersionId) {
    return null;
  }
  const rows = await db
    .prepare<[string], AssessmentItemRow>(
      `SELECT
         ejercicio_id,
         ejercicio,
         estado,
         motivo,
         resultado_esperado,
         resultado_leido,
         puntaje_maximo,
         puntos,
         evidencia_pagina,
         evidencia_paso,
         evidencia_ejercicio
       FROM cuadernillo_valoracion_item
       WHERE cuadernillo_id = ?
       ORDER BY orden ASC`,
    )
    .all(input.bookletId);

  if (rows.length === 0) {
    return null;
  }

  const items: ResultAssessmentItem[] = rows.map((row) => ({
    ejercicioId: row.ejercicio_id,
    ejercicio: row.ejercicio,
    estado: row.estado,
    motivo: row.motivo,
    resultadoEsperado: row.resultado_esperado,
    resultadoLeido: row.resultado_leido,
    puntajeMaximo: row.puntaje_maximo,
    puntos: row.puntos,
    evidencia:
      row.evidencia_pagina !== null && row.evidencia_paso !== null
        ? {
            pagina: row.evidencia_pagina,
            paso: row.evidencia_paso,
            ...(row.evidencia_ejercicio ? { ejercicio: row.evidencia_ejercicio } : {}),
          }
        : null,
  }));

  const scoredItems = items.filter(
    (item) => item.puntos !== null && item.puntajeMaximo !== null,
  );
  const totals = scoredItems.reduce(
    (sum, item) => ({
      points: sum.points + scoreUnits(item.puntos!),
      maximum: sum.maximum + scoreUnits(item.puntajeMaximo!),
    }),
    { points: 0n, maximum: 0n },
  );
  const subtotal =
    scoredItems.length > 0
      ? {
          puntos: scoreFromUnits(totals.points),
          puntajeMaximo: scoreFromUnits(totals.maximum),
        }
      : null;

  return {
    referenciaVersion: input.referenceVersionId,
    cuadernilloVersion: input.bookletVersion,
    puntajeMaximo: input.examMaximum,
    items,
    subtotal,
  };
}
