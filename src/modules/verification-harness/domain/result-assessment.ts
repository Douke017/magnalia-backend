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
  resolveParentKeysForReference,
  type OwnershipResolvedStep,
} from './step-ownership.js';
import {
  MAX_ASSESSMENT_REASON_LENGTH,
  RESULT_ASSESSMENT_STATUSES,
  type Phase1Observation,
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

const UNCOVERED_RUBRIC_REASON =
  'No hay criterios activos de la rúbrica aplicables a este ejercicio. Activa al menos un criterio general o del grupo correspondiente en la rúbrica de la asignatura.';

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

function buildStepAnchor(step: Pick<TranscribedStep, 'pagina' | 'paso' | 'ejercicio'>) {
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
    readonly resolvedSteps: readonly OwnershipResolvedStep[];
    readonly completePages: boolean;
    readonly verdictById: ReadonlyMap<string, AssessmentVerdict>;
    readonly conflictingExerciseIds: ReadonlySet<string>;
    readonly uncoveredExerciseIds: ReadonlySet<string>;
    readonly errorAnchors: ReadonlySet<number>;
    readonly blockingObservationAnchors: ReadonlySet<number>;
    readonly findEvidence: (anchor: {
      readonly pagina: number;
      readonly paso: number;
      readonly ejercicio?: string;
    }) => OwnershipResolvedStep | undefined;
  },
): ResultAssessmentItem {
  const criterion = entry.criterioResultado;
  if (!criterion || !criterion.resultadoEsperado.trim()) {
    return buildPendingItem(
      entry,
      'El ítem requiere un resultado esperado confirmado.',
    );
  }

  if (context.uncoveredExerciseIds.has(entry.ejercicioId)) {
    return buildPendingItem(entry, UNCOVERED_RUBRIC_REASON);
  }

  const verdict = context.verdictById.get(entry.ejercicioId);
  const uncertainBlock = context.resolvedSteps.find(
    (step) => step.continuityReviewFor === entry.claveEjercicio,
  );
  const rawCitedStep = verdict?.evidencia
    ? context.findEvidence(verdict.evidencia)
    : undefined;

  if (
    uncertainBlock ||
    rawCitedStep?.continuityReviewFor === entry.claveEjercicio
  ) {
    const target =
      rawCitedStep?.continuityReviewFor === entry.claveEjercicio
        ? rawCitedStep
        : uncertainBlock!;
    const pendingReason =
      verdict?.estado === 'PENDIENTE' &&
      !context.conflictingExerciseIds.has(entry.ejercicioId)
        ? sanitizeReasonText(verdict.motivo, '')
        : '';
    return buildPendingItem(
      entry,
      pendingReason ||
        `Revisa el inicio de la hoja ${target.pagina}. No se puede atribuir el desarrollo con certeza.`,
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

  const citedStep =
    rawCitedStep?.ownershipKind === 'ITEM' &&
    !rawCitedStep.continuityReviewFor &&
    rawCitedStep.resolvedExerciseId === entry.ejercicioId
      ? rawCitedStep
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
      stepReadResult ? readResult : null,
    );
  }

  if (!citedStep) {
    return buildPendingItem(
      entry,
      'La valoración no pudo anclarse a un paso atribuible de este ejercicio; requiere revisión docente.',
      null,
      null,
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

  if (
    verdict.estado === 'CORRECTO' &&
    context.errorAnchors.has(citedStep.physicalIndex)
  ) {
    return buildPendingItem(
      entry,
      'La respuesta citada como correcta también tiene un error señalado. Revisa el resultado.',
      normalizedEvidence,
      stepReadResult,
    );
  }

  const laterSameItemSteps = context.resolvedSteps.filter(
    (step) =>
      !step.continuityReviewFor &&
      step.ownershipKind === 'ITEM' &&
      step.resolvedExerciseId === entry.ejercicioId &&
      step.physicalIndex > citedStep.physicalIndex,
  );

  const laterDoubtfulStep = [...laterSameItemSteps]
    .reverse()
    .find((step) => step.lectura === 'DUDOSA' || step.latex === null);
  if (laterDoubtfulStep) {
    return buildPendingItem(
      entry,
      'Hay una lectura dudosa posterior que puede cambiar el resultado.',
      buildStepAnchor(laterDoubtfulStep),
    );
  }

  const laterExplicitClosing = [...laterSameItemSteps]
    .reverse()
    .find((step) => step.marcaCierre === 'RESPUESTA');
  if (laterExplicitClosing) {
    return buildPendingItem(
      entry,
      'Existe una respuesta posterior marcada como cierre en el mismo ejercicio; requiere revisión docente para confirmar el resultado vigente.',
      buildStepAnchor(laterExplicitClosing),
    );
  }

  if (verdict.estado === 'CORRECTO') {
    const laterFlaggedStep = laterSameItemSteps.find((step) =>
      context.blockingObservationAnchors.has(step.physicalIndex),
    );
    if (laterFlaggedStep) {
      return buildPendingItem(
        entry,
        'Existe una observación de revisión posterior al paso citado en el mismo ejercicio.',
        buildStepAnchor(laterFlaggedStep),
      );
    }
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
  readonly resolvedSteps: readonly OwnershipResolvedStep[];
  readonly verdicts: readonly AssessmentVerdict[];
  readonly observations?: readonly Phase1Observation[];
  readonly uncoveredExerciseIds?: ReadonlySet<string>;
  readonly referenceId: string;
  readonly version: number;
  readonly maximum: number | null;
  readonly completePages: boolean;
}): { readonly assessment: ResultAssessment; readonly total: number | null } {
  const parentKeys = resolveParentKeysForReference(input.reference);
  const referenceKeys = [
    ...new Set([
      ...input.reference.map((entry) => entry.claveEjercicio),
      ...parentKeys,
    ]),
  ];
  const { resolvedSteps } = input;
  const resolveKey = (label: string | undefined) =>
    evidenceExerciseKey(label, referenceKeys);
  const findEvidence = indexTranscriptionEvidence(resolvedSteps, referenceKeys);

  const { verdictById, conflictingExerciseIds } = indexVerdictsAndConflicts(
    input.verdicts,
    resolveKey,
  );
  const uncoveredExerciseIds =
    input.uncoveredExerciseIds ?? new Set<string>();
  const errorAnchors = new Set<number>();
  const blockingObservationAnchors = new Set<number>();
  for (const observation of input.observations ?? []) {
    const key = findEvidence(observation)?.physicalIndex;
    if (key === undefined) continue;
    if (observation.categoria === 'ERROR_SUSTENTADO') {
      errorAnchors.add(key);
      blockingObservationAnchors.add(key);
    } else if (observation.categoria === 'PROCEDIMIENTO_POR_REVISAR') {
      blockingObservationAnchors.add(key);
    }
  }

  const items = input.reference
    .filter((entry) => entry.evaluable)
    .map((entry) =>
      evaluateScoreableEntry(entry, {
        resolvedSteps,
        completePages: input.completePages,
        verdictById,
        conflictingExerciseIds,
        uncoveredExerciseIds,
        errorAnchors,
        blockingObservationAnchors,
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
