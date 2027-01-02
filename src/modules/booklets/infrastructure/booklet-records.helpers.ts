import { randomUUID } from 'node:crypto';
import type { BookletStatus } from '../../../common/constants/app.constants.js';
import {
  scoreFromUnits,
  scoreUnits,
} from '../../../common/validation/score-precision.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import type { ArtifactCache } from '../../../storage/artifact-cache.js';
import {
  parseExerciseSolutionDocument,
  resolveVerifiedExerciseStatement,
} from '../../../storage/markdown-solution.js';
import { parsePageTranscriptionYaml } from '../../../storage/yaml-document.js';
import type {
  ReferenceEntry,
  ReferenceExercise,
} from '../../exams/application/types/exams.types.js';
import { identifyReferenceExercise } from '../../exams/domain/reference-exercises.js';
import type { SelectiveRevalidationTarget } from '../application/ports/booklet-pipeline.port.js';
import type { ScoredComparisonResult } from '../../verification-harness/application/ports/verification.port.js';
import type {
  Phase1Observation,
  ResultAssessment,
  ResultAssessmentItem,
  TranscribedStep,
} from '../application/types/booklets.types.js';
import {
  fromStoredClosingMark,
  type HarnessStepState,
  mergeObservationsIntoHarnessSteps,
  orderStepsForHarness,
  orderTranscribedStepsForHarness,
  type RawHarnessPage,
  stepStateToObservationCategory,
} from '../../verification-harness/domain/harness-step-ordering.js';

export type BookletProcessState =
  | 'EN_COLA'
  | 'TRANSCRIBIENDO'
  | 'ESPERA_REFERENCIA'
  | 'VERIFICANDO'
  | 'POR_CONFIRMAR'
  | 'CONFIRMADO'
  | 'FALLIDO';

export type BookletReportState =
  | 'SIN_GENERAR'
  | 'PENDIENTE'
  | 'LISTO'
  | 'FALLIDO';

export function projectBookletStatus(
  processState: BookletProcessState,
  reportState: BookletReportState,
): BookletStatus {
  if (processState === 'FALLIDO') {
    return 'FALLIDO';
  }
  if (reportState === 'LISTO' || processState === 'CONFIRMADO') {
    return 'LISTO';
  }
  if (reportState === 'PENDIENTE') {
    return 'GENERANDO_PDF';
  }
  switch (processState) {
    case 'EN_COLA':
      return 'EN_COLA';
    case 'TRANSCRIBIENDO':
      return 'TRANSCRIBIENDO';
    case 'ESPERA_REFERENCIA':
      return 'ESPERA_REFERENCIA';
    case 'VERIFICANDO':
      return 'COMPARANDO';
    case 'POR_CONFIRMAR':
      return 'REQUIERE_REVISION';
  }
}

interface StoredDevelopmentStepRow {
  id: string;
  ejercicio_id: string | null;
  clave_familia_compartida: string | null;
  etiqueta_ejercicio: string;
  pagina_numero: number;
  orden: number;
  region_x: number | null;
  region_y: number | null;
  region_ancho: number | null;
  region_alto: number | null;
  latex_leido: string | null;
  latex_corregido_docente: string | null;
  marca_cierre: string | null;
  estado_paso: string;
  detalle_verificacion: string | null;
}

interface PageTranscriptionObjectRow {
  numero: number;
  clave_almacenamiento: string | null;
  sha256: string | null;
}

interface ExerciseSolutionRow {
  id: string;
  orden: number;
  clave_ejercicio: string;
  etiqueta_ejercicio: string;
  enunciado_latex: string;
  elemento_nombre: string;
  resultado_esperado_latex: string | null;
  puntaje_maximo: number | null;
  solucion_clave: string | null;
  solucion_sha256: string | null;
}

interface AssessmentJoinRow {
  current_reference: boolean;
  ejercicio_id: string;
  ejercicio: string;
  estado_evaluacion: ResultAssessmentItem['estado'];
  fundamento: string;
  resultado_esperado_latex: string | null;
  resultado_leido_latex: string | null;
  puntaje_maximo: number | null;
  puntaje_propuesto: number | null;
  puntaje_final: number | null;
  motivo_docente: string | null;
  evidencia_pagina: number | null;
  evidencia_paso: number | null;
  evidencia_ejercicio: string | null;
}

export async function loadBookletStepsAndObservations(
  db: SqlConnection,
  artifactCache: ArtifactCache,
  bookletId: string,
): Promise<{
  readonly transcription: TranscribedStep[];
  readonly observations: Phase1Observation[];
}> {
  const stepRows = await db
    .prepare<[string], StoredDevelopmentStepRow>(
      `SELECT
         id, ejercicio_id, clave_familia_compartida, etiqueta_ejercicio,
         pagina_numero,
         orden,
         region_x,
         region_y,
         region_ancho,
         region_alto,
         latex_leido,
         latex_corregido_docente,
         marca_cierre,
         estado_paso,
         detalle_verificacion
       FROM paso_desarrollo
       WHERE cuadernillo_id = ?
       ORDER BY pagina_numero ASC, orden ASC`,
    )
    .all(bookletId);

  if (stepRows.length > 0) {
    const pagesByNumber = new Map<number, RawHarnessPage['steps'][number][]>();
    for (const row of stepRows) {
      const effectiveLatex = row.latex_corregido_docente ?? row.latex_leido;
      const reading: TranscribedStep['lectura'] =
        row.estado_paso === 'DUDA_LECTURA' || effectiveLatex === null
          ? 'DUDOSA'
          : 'LEGIBLE';
      const closingMark = fromStoredClosingMark(row.marca_cierre);
      const hasRegion =
        row.region_x !== null &&
        row.region_y !== null &&
        row.region_ancho !== null &&
        row.region_alto !== null;
      const list = pagesByNumber.get(row.pagina_numero) ?? [];
      list.push({
        pasoId: row.id,
        ejercicioId: row.ejercicio_id,
        corregido: row.latex_corregido_docente !== null,
        ...(row.latex_corregido_docente !== null
          ? { latexOriginal: row.latex_leido }
          : {}),
        ...(hasRegion
          ? {
              region: {
                x: row.region_x!,
                y: row.region_y!,
                ancho: row.region_ancho!,
                alto: row.region_alto!,
              },
            }
          : {}),
        ejercicio: row.etiqueta_ejercicio,
        latex: reading === 'DUDOSA' ? null : effectiveLatex,
        lectura: reading,
        ...(closingMark !== undefined ? { marcaCierre: closingMark } : {}),
      });
      pagesByNumber.set(row.pagina_numero, list);
    }

    const ordered = orderStepsForHarness(
      [...pagesByNumber.entries()].map(([pageNumber, steps]) => ({
        pageNumber,
        steps,
      })),
    );

    const observations: Phase1Observation[] = [];
    for (let index = 0; index < stepRows.length; index += 1) {
      const rawRow = stepRows[index]!;
      const orderedStep = ordered[index]!;
      const category = stepStateToObservationCategory(rawRow.estado_paso);
      if (category && rawRow.detalle_verificacion) {
        observations.push({
          ejercicio: orderedStep.ejercicio,
          pagina: orderedStep.pagina,
          paso: orderedStep.paso,
          categoria: category,
          detalle: rawRow.detalle_verificacion,
        });
      }
    }

    const transcription: TranscribedStep[] = ordered.map(
      ({ ejercicio, pagina, paso, latex, lectura, marcaCierre, latexOriginal, region }, index) => ({
        pasoId: stepRows[index]!.id,
        ejercicioId: stepRows[index]!.ejercicio_id,
        ...(stepRows[index]!.clave_familia_compartida ? {
          ownershipKind: 'FAMILY_SHARED' as const,
          resolvedFamilyKey: stepRows[index]!.clave_familia_compartida,
        } : {}),
        corregido: stepRows[index]!.latex_corregido_docente !== null,
        ...(latexOriginal !== undefined ? { latexOriginal } : {}),
        ...(region !== undefined ? { region } : {}),
        ejercicio,
        pagina,
        paso,
        latex,
        lectura,
        ...(marcaCierre !== undefined ? { marcaCierre } : {}),
      }),
    );

    return { transcription, observations };
  }

  const transcription = await loadOriginalBookletTranscription(
    db, artifactCache, bookletId, 'available',
  );
  return { transcription, observations: [] };
}

// The live report may be partial. A replay must account for every original
// page, even when the current report already has corrected development rows.
export async function loadOriginalBookletTranscription(
  db: SqlConnection,
  artifactCache: Pick<ArtifactCache, 'getTextBySha256'>,
  bookletId: string,
  mode: 'available' | 'complete',
): Promise<TranscribedStep[]> {
  const pageObjects = await db
    .prepare<[string], PageTranscriptionObjectRow>(
      `SELECT
         cp.numero,
         op.clave_almacenamiento,
         op.sha256
       FROM cuadernillo_pagina cp
       LEFT JOIN objeto_privado op
         ON op.id = cp.transcripcion_objeto_id AND op.estado = 'CONFIRMADO'
       WHERE cp.cuadernillo_id = ?
       ORDER BY cp.numero ASC`,
    )
    .all(bookletId);

  const rawPages: RawHarnessPage[] = [];
  if (mode === 'complete' && !pageObjects.length) throw new Error('incomplete');
  for (const [index, page] of pageObjects.entries()) {
    if (!page.clave_almacenamiento || !page.sha256) {
      if (mode === 'complete') throw new Error('incomplete');
      continue;
    }
    const yamlContent = await artifactCache.getTextBySha256(
      page.clave_almacenamiento,
      page.sha256,
    );
    const parsed = parsePageTranscriptionYaml(yamlContent);
    if (mode === 'complete' && (page.numero !== index + 1 || parsed.pageNumber !== page.numero)) {
      throw new Error('incomplete');
    }
    rawPages.push({
      pageNumber: page.numero,
      steps: parsed.steps.map((step) => ({
        ejercicio: step.ejercicio,
        latex: step.latex,
        lectura: step.lectura,
        ...(step.region
          ? {
              region: {
                x: step.region.x,
                y: step.region.y,
                ancho: step.region.width,
                alto: step.region.height,
              },
            }
          : {}),
        ...(step.marcaCierre !== undefined
          ? {
              marcaCierre:
                step.marcaCierre === 'FINAL'
                  ? 'LIMITE_VISIBLE'
                  : step.marcaCierre,
            }
          : {}),
      })),
    });
  }

  const ordered = orderStepsForHarness(rawPages);
  const transcription: TranscribedStep[] = ordered.map(
    ({ ejercicio, pagina, paso, latex, lectura, marcaCierre, region }) => ({
      ejercicio,
      pagina,
      paso,
      latex,
      lectura,
      ...(marcaCierre !== undefined ? { marcaCierre } : {}),
      ...(region !== undefined ? { region } : {}),
    }),
  );

  return transcription;
}

export async function loadExamReferenceEntries(
  db: SqlConnection,
  artifactCache: ArtifactCache,
  examId: string,
  referenceId: string,
): Promise<{
  readonly entries: ReferenceEntry[];
  readonly exercises: ReferenceExercise[];
}> {
  const rows = await db
    .prepare<[string, string], ExerciseSolutionRow>(
      `SELECT
         ej.id,
         ej.orden,
         ej.clave_ejercicio,
         ej.etiqueta_ejercicio,
         ej.enunciado_latex,
         ec.nombre AS elemento_nombre,
         ej.resultado_esperado_latex,
         ej.puntaje_maximo,
         op.clave_almacenamiento AS solucion_clave,
         op.sha256 AS solucion_sha256
       FROM ejercicio ej
       INNER JOIN elemento_competencia ec ON ec.id = ej.elemento_id
       LEFT JOIN objeto_privado op
         ON op.id = ej.solucion_objeto_id AND op.estado = 'CONFIRMADO'
       WHERE ej.examen_id = ?
         AND EXISTS (SELECT 1 FROM examen e WHERE e.id=ej.examen_id AND e.referencia_version=?)
       ORDER BY ej.orden ASC`,
    )
    .all(examId, referenceId);

  const entries: ReferenceEntry[] = [];
  const exercises: ReferenceExercise[] = [];

  for (const row of rows) {
    let parsedDocument: ReturnType<typeof parseExerciseSolutionDocument> | null =
      null;
    let steps: ReferenceEntry['pasos'] = [];
    if (row.solucion_clave && row.solucion_sha256) {
      const markdown = await artifactCache.getTextBySha256(
        row.solucion_clave,
        row.solucion_sha256,
      );
      parsedDocument = parseExerciseSolutionDocument(markdown);
      steps = [...parsedDocument.steps];
    }
    const { key, parentKey } = identifyReferenceExercise(
      row.etiqueta_ejercicio,
    );
    const criterion =
      row.resultado_esperado_latex !== null
        ? {
            resultadoEsperado: row.resultado_esperado_latex,
            puntajeMaximo: row.puntaje_maximo,
          }
        : null;
    const statement = resolveVerifiedExerciseStatement({
      storedStatementLatex: row.enunciado_latex,
      exerciseLabel: row.etiqueta_ejercicio,
      parsedDocument,
    });
    const competencyElement = row.elemento_nombre.trim() || undefined;

    entries.push({
      ejercicioId: row.id,
      ejercicio: row.etiqueta_ejercicio,
      claveEjercicio: row.clave_ejercicio || key,
      clavePadre: parentKey,
      ...(statement ? { enunciado: statement } : {}),
      ...(competencyElement ? { elementoCompetencia: competencyElement } : {}),
      pasos: steps,
      criterioResultado: criterion,
    });

    exercises.push({
      ejercicio: row.etiqueta_ejercicio,
      ...(statement ? { enunciado: statement } : {}),
      pasos: steps,
      ...(criterion ? { criterioResultado: criterion } : {}),
    });
  }

  return { entries, exercises };
}

export async function replaceBookletDevelopmentSteps(
  db: SqlConnection,
  bookletId: string,
  input: Pick<ScoredComparisonResult, 'resolvedSteps' | 'observations'> | {
    readonly transcription: readonly TranscribedStep[];
    readonly observations: readonly Phase1Observation[];
  },
): Promise<void> {
  await db
    .prepare('DELETE FROM paso_desarrollo WHERE cuadernillo_id = ?')
    .run(bookletId);

  // Only a manual review without a comparison needs to reconstruct raw rows.
  const { observations } = input;
  const ordered = 'resolvedSteps' in input
    ? input.resolvedSteps
    : orderTranscribedStepsForHarness(
        input.transcription.length > 0 ? input.transcription : observations.map(
          ({ ejercicio, pagina, paso }) => ({ ejercicio, pagina, paso, latex: null, lectura: 'DUDOSA' }),
        ),
      );
  if (!ordered.length) return;
  const rows = mergeObservationsIntoHarnessSteps(ordered, observations);

  const insert = db.prepare(
    `INSERT INTO paso_desarrollo (
       id,
       cuadernillo_id,
       ejercicio_id,
       clave_familia_compartida,
       etiqueta_ejercicio,
       pagina_numero,
       orden,
       region_x,
       region_y,
       region_ancho,
       region_alto,
       latex_leido,
       marca_cierre,
       estado_paso,
       tipo_error_codigo,
       detalle_verificacion
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const row of rows) {
    await insert.run(
      randomUUID(),
      bookletId,
      row.exerciseId,
      row.sharedFamilyKey ?? null,
      row.exerciseLabel,
      row.pageNumber,
      row.pageOrder,
      row.region?.x ?? null,
      row.region?.y ?? null,
      row.region?.ancho ?? null,
      row.region?.alto ?? null,
      row.readLatex,
      row.storedClosingMark,
      row.stepState,
      row.errorTypeCode,
      row.verificationDetail,
    );
  }
}

export async function applySelectiveExerciseRevalidation(
  db: SqlConnection,
  input: {
    readonly bookletId: string;
    readonly examMaximum: number | null;
    readonly target: SelectiveRevalidationTarget;
    readonly result: ScoredComparisonResult;
    readonly rubricObjectId?: string | null;
  },
): Promise<{
  readonly proposedScore: number | null;
  readonly uncertainReading: boolean;
}> {
  const {
    bookletId,
    examMaximum,
    target,
    result,
    rubricObjectId = null,
  } = input;

  const lockedSteps = await db
    .prepare<
      [string, string],
      {
        id: string;
        pagina_numero: number;
        orden: number;
        latex_corregido_docente: string | null;
      }
    >(
      `SELECT id, pagina_numero, orden, latex_corregido_docente
       FROM paso_desarrollo
       WHERE cuadernillo_id = ? AND ejercicio_id = ?
       ORDER BY pagina_numero ASC, orden ASC
       FOR UPDATE`,
    )
    .all(bookletId, target.exerciseId);

  const scopedOrdered = result.resolvedSteps.filter(
    (step) => step.resolvedExerciseId === target.exerciseId,
  );
  const mergedRows = mergeObservationsIntoHarnessSteps(
    scopedOrdered,
    result.observations,
  );
  const mergedByStepId = new Map(
    mergedRows
      .filter((row) => row.stepId !== undefined)
      .map((row) => [row.stepId!, row]),
  );

  const updateDependentStep = db.prepare(
    `UPDATE paso_desarrollo
     SET estado_paso = ?,
         tipo_error_codigo = ?,
         detalle_verificacion = ?,
         paso_origen_error_id = NULL
     WHERE id = ? AND cuadernillo_id = ?`,
  );

  for (const row of lockedSteps) {
    const isDependent =
      row.pagina_numero > target.pageNumber ||
      (row.pagina_numero === target.pageNumber &&
        row.orden >= target.pageOrder);
    if (!isDependent) {
      continue;
    }
    const evaluated = mergedByStepId.get(row.id);
    const preserveRectified =
      (row.id === target.stepId || row.latex_corregido_docente !== null) &&
      (!evaluated || evaluated.stepState === 'VALIDO');
    const nextState: HarnessStepState = preserveRectified
      ? 'RECTIFICADO'
      : (evaluated?.stepState ?? 'VALIDO');
    const nextErrorCode = preserveRectified
      ? null
      : (evaluated?.errorTypeCode ?? null);
    const nextDetail = preserveRectified
      ? null
      : (evaluated?.verificationDetail ?? null);

    await updateDependentStep.run(
      nextState,
      nextErrorCode,
      nextDetail,
      row.id,
      bookletId,
    );
  }

  const revalidatedItem = result.assessment.items.find(
    (item) => item.ejercicioId === target.exerciseId,
  );
  if (revalidatedItem) {
    await db
      .prepare(
        `UPDATE valoracion_ejercicio
         SET estado_evaluacion = ?,
             rubrica_objeto_id = ?,
             resultado_leido_latex = ?,
             evidencia_pagina = ?,
             evidencia_paso = ?,
             evidencia_ejercicio = ?,
             puntaje_propuesto = ?,
             fundamento = ?,
             accion_docente = CASE
               WHEN puntaje_final IS NULL THEN NULL
               WHEN ?::puntaje IS NULL THEN 'RESUELTA_MANUAL'
               WHEN puntaje_final = ?::puntaje THEN 'ACEPTADA'
               ELSE 'AJUSTADA'
             END
         WHERE cuadernillo_id = ? AND ejercicio_id = ?`,
      )
      .run(
        revalidatedItem.estado,
        rubricObjectId,
        revalidatedItem.resultadoLeido,
        revalidatedItem.evidencia?.pagina ?? null,
        revalidatedItem.evidencia?.paso ?? null,
        revalidatedItem.evidencia?.ejercicio ?? null,
        revalidatedItem.puntos,
        revalidatedItem.motivo.trim() || 'Pendiente de revisión docente.',
        revalidatedItem.puntos,
        revalidatedItem.puntos,
        bookletId,
        target.exerciseId,
      );
  }

  const proposalRows = await db
    .prepare<
      [string],
      {
        estado_evaluacion: ResultAssessmentItem['estado'];
        puntaje_propuesto: number | null;
        puntaje_maximo: number | null;
      }
    >(
      `SELECT v.estado_evaluacion, v.puntaje_propuesto, j.puntaje_maximo
       FROM valoracion_ejercicio v
       INNER JOIN ejercicio j ON j.id = v.ejercicio_id
       WHERE v.cuadernillo_id = ?
       ORDER BY j.orden ASC`,
    )
    .all(bookletId);

  let proposedScore: number | null = null;
  if (
    examMaximum !== null &&
    proposalRows.length > 0 &&
    proposalRows.every(
      (row) =>
        row.estado_evaluacion !== 'PENDIENTE' &&
        row.puntaje_propuesto !== null &&
        row.puntaje_maximo !== null,
    )
  ) {
    const totals = proposalRows.reduce(
      (sum, row) => ({
        points: sum.points + scoreUnits(row.puntaje_propuesto!),
        maximum: sum.maximum + scoreUnits(row.puntaje_maximo!),
      }),
      { points: 0n, maximum: 0n },
    );
    if (totals.maximum === scoreUnits(examMaximum)) {
      proposedScore = scoreFromUnits(totals.points);
    }
  }

  const uncertainRow = await db
    .prepare<[string], { uncertain: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM paso_desarrollo
         WHERE cuadernillo_id = ?
           AND (
             estado_paso = 'DUDA_LECTURA'
             OR COALESCE(latex_corregido_docente, latex_leido) IS NULL
           )
       ) AS uncertain`,
    )
    .get(bookletId);

  return {
    proposedScore,
    uncertainReading: uncertainRow?.uncertain === true,
  };
}

export async function replaceBookletExerciseAssessments(
  db: SqlConnection,
  bookletId: string,
  assessment: ResultAssessment,
  rubricObjectId: string | null = null,
): Promise<void> {
  await db
    .prepare('DELETE FROM valoracion_ejercicio WHERE cuadernillo_id = ?')
    .run(bookletId);

  const insert = db.prepare(
    `INSERT INTO valoracion_ejercicio (
       cuadernillo_id,
       ejercicio_id,
       rubrica_objeto_id,
       estado_evaluacion,
       resultado_leido_latex,
       evidencia_pagina,
       evidencia_paso,
       evidencia_ejercicio,
       puntaje_propuesto,
       fundamento
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const item of assessment.items) {
    await insert.run(
      bookletId,
      item.ejercicioId,
      rubricObjectId,
      item.estado,
      item.resultadoLeido,
      item.evidencia?.pagina ?? null,
      item.evidencia?.paso ?? null,
      item.evidencia?.ejercicio ?? null,
      item.puntos,
      item.motivo.trim() || 'Pendiente de revisión docente.',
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
    .prepare<[string, string], AssessmentJoinRow>(
      `SELECT
         e.referencia_version=? AS current_reference,
         v.ejercicio_id,
         j.etiqueta_ejercicio AS ejercicio,
         v.estado_evaluacion,
         v.fundamento,
         j.resultado_esperado_latex,
         v.resultado_leido_latex,
         j.puntaje_maximo,
         v.puntaje_propuesto,
         v.puntaje_final,
         v.motivo_docente,
         v.evidencia_pagina,
         v.evidencia_paso,
         v.evidencia_ejercicio
       FROM valoracion_ejercicio v
       INNER JOIN ejercicio j ON j.id = v.ejercicio_id
       JOIN examen e ON e.id=j.examen_id
       WHERE v.cuadernillo_id = ?
       ORDER BY j.orden ASC`,
    )
    .all(input.referenceVersionId, input.bookletId);

  if (rows.length === 0) {
    return null;
  }

  const items: ResultAssessmentItem[] = rows.map((row) => ({
    ejercicioId: row.ejercicio_id,
    ejercicio: row.ejercicio,
    estado: row.estado_evaluacion,
    revisadoPorDocente: row.puntaje_final !== null,
    ...(row.puntaje_final !== null && row.motivo_docente
      ? { comentarioDocente: row.motivo_docente }
      : {}),
    motivo: row.puntaje_final !== null ? 'Puntaje asignado por el docente.' : row.fundamento,
    resultadoEsperado: row.current_reference ? row.resultado_esperado_latex : null,
    resultadoLeido: row.puntaje_final !== null ? null : row.resultado_leido_latex,
    puntajeMaximo: row.current_reference ? row.puntaje_maximo : null,
    puntos: row.puntaje_final ?? row.puntaje_propuesto,
    evidencia:
      row.evidencia_pagina !== null && row.evidencia_paso !== null
        ? {
            pagina: row.evidencia_pagina,
            paso: row.evidencia_paso,
            ...(row.evidencia_ejercicio
              ? { ejercicio: row.evidencia_ejercicio }
              : {}),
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
  let subtotal =
    scoredItems.length > 0
      ? {
          puntos: scoreFromUnits(totals.points),
          puntajeMaximo: scoreFromUnits(totals.maximum),
        }
      : null;

  // Historical exercise weights cannot be reconstructed from the new
  // solution. Sum only persisted points on the unchanged exam scale.
  if (
    !rows[0].current_reference &&
    input.examMaximum !== null &&
    items.every((item) => item.puntos !== null)
  ) {
    const points = items.reduce((sum, item) => sum + scoreUnits(item.puntos!), 0n);
    if (points <= scoreUnits(input.examMaximum)) {
      subtotal = { puntos: scoreFromUnits(points), puntajeMaximo: input.examMaximum };
    }
  }

  return {
    referenciaVersion: input.referenceVersionId,
    cuadernilloVersion: input.bookletVersion,
    puntajeMaximo: input.examMaximum,
    items,
    subtotal,
  };
}

export function reviewScore(
  assessment: ResultAssessment | null,
  fallback: number | null,
): number | null {
  if (!assessment) return fallback;
  const { items, subtotal, puntajeMaximo } = assessment;
  if (items.some((item) => item.puntos === null)) return null;
  if (!items.some((item) => item.revisadoPorDocente)) return fallback;
  if (!subtotal || puntajeMaximo === null) return null;

  // Partial weights never justify a total. In historical rows every weight
  // is withheld and the subtotal was built only from a complete decision.
  const weighted = items.filter((item) => item.puntajeMaximo !== null).length;
  if (weighted && weighted !== items.length) return null;
  return scoreUnits(puntajeMaximo) === scoreUnits(subtotal.puntajeMaximo) ? subtotal.puntos : null;
}
