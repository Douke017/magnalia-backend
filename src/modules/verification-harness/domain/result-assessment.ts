import {
  scoreFromUnits,
  scoreUnits,
} from '../../../common/validation/score-precision.js';
import { cleanReadResult } from '../../../common/validation/read-result.js';
import {
  evidenceExerciseKey,
  indexTranscriptionEvidence,
} from './transcription-evidence.js';
import {
  MAX_ASSESSMENT_REASON_LENGTH,
  RESULT_ASSESSMENT_STATUSES,
  type ResultAssessment,
  type ResultAssessmentItem,
  type TranscribedStep,
} from './booklet-evaluation.types.js';

export interface AssessmentReferenceItem {
  readonly ejercicioId: string;
  readonly ejercicio: string;
  readonly claveEjercicio: string;
  readonly clavePadre: string | null;
  readonly criterioResultado: {
    readonly resultadoEsperado: string;
    readonly puntajeMaximo: number | null;
  } | null;
  readonly evaluable: boolean;
}

export interface AssessmentVerdict {
  readonly ejercicioId: string;
  readonly estado: ResultAssessmentItem['estado'];
  readonly motivo: string;
  readonly resultadoLeido: string | null;
  readonly evidencia: ResultAssessmentItem['evidencia'];
}

const VALID_STATUSES = new Set<string>(RESULT_ASSESSMENT_STATUSES);

function sanitizeReasonText(
  raw: string | null | undefined,
  fallback: string,
  max = MAX_ASSESSMENT_REASON_LENGTH,
): string {
  const clean = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!clean) {
    return fallback;
  }
  const codePoints = Array.from(clean);
  return codePoints.length <= max ? clean : codePoints.slice(0, max).join('');
}

function normalizeComparableResult(text: string | null): string {
  return (cleanReadResult(text) ?? '').normalize('NFC').replace(/\s+/gu, ' ');
}

function buildStepAnchor(step: TranscribedStep) {
  return { pagina: step.pagina, paso: step.paso, ejercicio: step.ejercicio };
}

function buildPendingItem(
  entry: AssessmentReferenceItem,
  reason: string,
  evidence: ResultAssessmentItem['evidencia'] = null,
  readResult: string | null = null,
): ResultAssessmentItem {
  return {
    ejercicioId: entry.ejercicioId,
    ejercicio: entry.ejercicio,
    estado: 'PENDIENTE',
    motivo: reason,
    resultadoEsperado: entry.criterioResultado?.resultadoEsperado ?? null,
    resultadoLeido: readResult,
    puntajeMaximo: entry.criterioResultado?.puntajeMaximo ?? null,
    puntos: null,
    evidencia: evidence,
  };
}

function indexVerdictsAndConflicts(
  verdicts: readonly AssessmentVerdict[],
  resolveKey: (label: string | undefined) => string | undefined,
): {
  readonly verdictById: ReadonlyMap<string, AssessmentVerdict>;
  readonly conflictingExerciseIds: ReadonlySet<string>;
} {
  const verdictById = new Map<string, AssessmentVerdict>();
  const conflictingExerciseIds = new Set<string>();

  for (const verdict of verdicts) {
    const previous = verdictById.get(verdict.ejercicioId);
    if (
      previous &&
      (previous.estado !== verdict.estado ||
        normalizeComparableResult(previous.resultadoLeido) !==
          normalizeComparableResult(verdict.resultadoLeido) ||
        previous.evidencia?.pagina !== verdict.evidencia?.pagina ||
        previous.evidencia?.paso !== verdict.evidencia?.paso ||
        resolveKey(previous.evidencia?.ejercicio) !==
          resolveKey(verdict.evidencia?.ejercicio))
    ) {
      conflictingExerciseIds.add(verdict.ejercicioId);
    }
    verdictById.set(verdict.ejercicioId, verdict);
  }

  return { verdictById, conflictingExerciseIds };
}

function evaluateScoreableEntry(
  entry: AssessmentReferenceItem,
  context: {
    readonly transcription: readonly TranscribedStep[];
    readonly completePages: boolean;
    readonly verdictById: ReadonlyMap<string, AssessmentVerdict>;
    readonly conflictingExerciseIds: ReadonlySet<string>;
    readonly resolveKey: (label: string | undefined) => string | undefined;
    readonly findEvidence: ReturnType<typeof indexTranscriptionEvidence>;
  },
): ResultAssessmentItem {
  const criterion = entry.criterioResultado;
  if (!criterion || !criterion.resultadoEsperado.trim()) {
    return buildPendingItem(
      entry,
      'El ítem requiere un resultado esperado confirmado.',
    );
  }

  const verdict = context.verdictById.get(entry.ejercicioId);
  const uncertainBlock = context.transcription.find(
    (step) => step.continuityReviewFor === entry.claveEjercicio,
  );
  const preliminarCited = verdict?.evidencia
    ? context.findEvidence(verdict.evidencia)
    : undefined;

  if (uncertainBlock || preliminarCited?.continuityReviewFor) {
    const target = preliminarCited?.continuityReviewFor
      ? preliminarCited
      : uncertainBlock!;
    const pendingReason =
      verdict?.estado === 'PENDIENTE' &&
      !context.conflictingExerciseIds.has(entry.ejercicioId)
        ? sanitizeReasonText(verdict.motivo, '')
        : '';
    return buildPendingItem(
      entry,
      pendingReason ||
        `Revisa el inicio de la hoja ${target.pagina}. La numeración se repite y no permite atribuir el desarrollo con certeza.`,
      buildStepAnchor(target),
    );
  }

  if (context.conflictingExerciseIds.has(entry.ejercicioId)) {
    return buildPendingItem(
      entry,
      'La evaluación devolvió veredictos incompatibles para el mismo ítem.',
    );
  }

  if (!verdict || !VALID_STATUSES.has(verdict.estado)) {
    return buildPendingItem(
      entry,
      'No se obtuvo una valoración verificable para este ítem; requiere revisión docente.',
    );
  }

  const entryKey = entry.claveEjercicio;
  const citedKey = context.resolveKey(verdict.evidencia?.ejercicio);
  const allowsCitedExercise =
    citedKey === entryKey ||
    (entry.clavePadre !== null && citedKey === entry.clavePadre) ||
    citedKey === 'sin identificar';
  const citedStep =
    verdict.evidencia && allowsCitedExercise
      ? context.findEvidence(verdict.evidencia)
      : undefined;
  const normalizedEvidence = citedStep ? buildStepAnchor(citedStep) : null;
  const stepReadResult =
    citedStep?.lectura === 'LEGIBLE' ? cleanReadResult(citedStep.latex) : null;
  const modelReadResult = cleanReadResult(verdict.resultadoLeido);
  const readResult = modelReadResult ?? stepReadResult;

  if (verdict.estado === 'PENDIENTE') {
    return buildPendingItem(
      entry,
      sanitizeReasonText(
        verdict.motivo,
        'El resultado requiere revisión docente.',
      ),
      normalizedEvidence,
      readResult,
    );
  }

  if (!citedStep) {
    return buildPendingItem(
      entry,
      'La valoración no pudo anclarse a un paso existente de la transcripción; requiere revisión docente.',
      null,
      stepReadResult,
    );
  }

  if (citedStep.lectura === 'DUDOSA' || citedStep.latex === null) {
    return buildPendingItem(
      entry,
      'El paso citado presenta lectura dudosa y requiere revisión docente.',
      normalizedEvidence,
      null,
    );
  }

  const laterSameItemSteps = context.transcription
    .filter(
      (step) =>
        !step.continuityReviewFor &&
        context.resolveKey(step.ejercicio) === entryKey &&
        (step.pagina > citedStep.pagina ||
          (step.pagina === citedStep.pagina && step.paso > citedStep.paso)),
    )
    .sort((a, b) => a.pagina - b.pagina || a.paso - b.paso);
  const finalStep = laterSameItemSteps.at(-1);
  if (
    finalStep &&
    (finalStep.lectura === 'DUDOSA' || finalStep.latex === null)
  ) {
    return buildPendingItem(
      entry,
      'Hay una lectura dudosa posterior que puede cambiar el resultado.',
      buildStepAnchor(finalStep),
    );
  }

  if (verdict.estado !== 'INCONCLUSO' && !readResult) {
    return buildPendingItem(
      entry,
      'El fragmento citado no contiene un resultado legible.',
      normalizedEvidence,
      stepReadResult,
    );
  }

  if (verdict.estado === 'INCONCLUSO' && !context.completePages) {
    return buildPendingItem(
      entry,
      'Falta confirmar que se cargaron todas las hojas del cuadernillo.',
      normalizedEvidence,
      readResult,
    );
  }

  const points =
    criterion.puntajeMaximo === null
      ? null
      : verdict.estado === 'CORRECTO'
        ? criterion.puntajeMaximo
        : 0;

  const defaultReason =
    verdict.estado === 'CORRECTO'
      ? 'El resultado final es equivalente al esperado.'
      : verdict.estado === 'INCORRECTO'
        ? 'La respuesta no cumple los criterios del ejercicio.'
        : 'El desarrollo no alcanza el resultado solicitado.';

  return {
    ejercicioId: entry.ejercicioId,
    ejercicio: entry.ejercicio,
    estado: verdict.estado,
    motivo: sanitizeReasonText(verdict.motivo, defaultReason),
    resultadoEsperado: criterion.resultadoEsperado,
    resultadoLeido: verdict.estado === 'INCONCLUSO' ? null : readResult,
    puntajeMaximo: criterion.puntajeMaximo,
    puntos: points,
    evidencia: normalizedEvidence,
  };
}

function computeAssessmentTotals(
  items: readonly ResultAssessmentItem[],
  examMaximum: number | null,
): {
  readonly subtotal: ResultAssessment['subtotal'];
  readonly total: number | null;
} {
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

  const allScored =
    items.length > 0 &&
    items.every(
      (item) =>
        item.estado !== 'PENDIENTE' &&
        item.puntos !== null &&
        item.puntajeMaximo !== null,
    );
  const total =
    allScored &&
    examMaximum !== null &&
    totals.maximum === scoreUnits(examMaximum)
      ? subtotal!.puntos
      : null;

  return { subtotal, total };
}

export function assessBookletResults(input: {
  readonly reference: readonly AssessmentReferenceItem[];
  readonly transcription: readonly TranscribedStep[];
  readonly verdicts: readonly AssessmentVerdict[];
  readonly referenceId: string;
  readonly version: number;
  readonly maximum: number | null;
  readonly completePages: boolean;
}): { readonly assessment: ResultAssessment; readonly total: number | null } {
  const referenceKeys = input.reference.map((entry) => entry.claveEjercicio);
  const resolveKey = (label: string | undefined) =>
    evidenceExerciseKey(label, referenceKeys);
  const findEvidence = indexTranscriptionEvidence(
    input.transcription,
    referenceKeys,
  );
  const { verdictById, conflictingExerciseIds } = indexVerdictsAndConflicts(
    input.verdicts,
    resolveKey,
  );

  const items = input.reference
    .filter((entry) => entry.evaluable)
    .map((entry) =>
      evaluateScoreableEntry(entry, {
        transcription: input.transcription,
        completePages: input.completePages,
        verdictById,
        conflictingExerciseIds,
        resolveKey,
        findEvidence,
      }),
    );

  const { subtotal, total } = computeAssessmentTotals(items, input.maximum);

  return {
    assessment: {
      referenciaVersion: input.referenceId,
      cuadernilloVersion: input.version,
      puntajeMaximo: input.maximum,
      items,
      subtotal,
    },
    total,
  };
}
