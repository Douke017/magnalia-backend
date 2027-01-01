import { scoreFromUnits, scoreUnits } from '../../../common/validation/score-precision.js';
import { cleanReadResult } from '../../../common/validation/read-result.js';
import { evidenceExerciseKey, indexTranscriptionEvidence } from './transcription-evidence.js';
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
  readonly criterioResultado: { readonly resultadoEsperado: string; readonly puntajeMaximo: number | null } | null;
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

function sanitizeText(
  raw: string | null | undefined,
  fallback: string,
  max = MAX_ASSESSMENT_REASON_LENGTH,
): string {
  const clean = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!clean) return fallback;
  const codePoints = Array.from(clean);
  return codePoints.length <= max ? clean : codePoints.slice(0, max).join('');
}

function normalizeEvidenceText(text: string | null): string {
  return (cleanReadResult(text) ?? '').normalize('NFC').replace(/\s+/gu, ' ');
}

function stepAnchor(step: TranscribedStep) {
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
  const exerciseKey = (label: string | undefined) => evidenceExerciseKey(label, referenceKeys);
  const findEvidence = indexTranscriptionEvidence(input.transcription, referenceKeys);
  const verdictById = new Map<string, AssessmentVerdict>();
  const conflicts = new Set<string>();
  for (const verdict of input.verdicts) {
    const previous = verdictById.get(verdict.ejercicioId);
    if (previous && (
      previous.estado !== verdict.estado ||
      normalizeEvidenceText(previous.resultadoLeido) !== normalizeEvidenceText(verdict.resultadoLeido) ||
      previous.evidencia?.pagina !== verdict.evidencia?.pagina ||
      previous.evidencia?.paso !== verdict.evidencia?.paso ||
      exerciseKey(previous.evidencia?.ejercicio) !== exerciseKey(verdict.evidencia?.ejercicio)
    )) conflicts.add(verdict.ejercicioId);
    verdictById.set(verdict.ejercicioId, verdict);
  }

  const items: ResultAssessmentItem[] = input.reference
    .filter((entry) => entry.evaluable)
    .map((entry): ResultAssessmentItem => {
      const criterion = entry.criterioResultado;
      if (!criterion || !criterion.resultadoEsperado.trim()) {
        return buildPendingItem(
          entry,
          'El ítem requiere un resultado esperado confirmado.',
        );
      }

      const verdict = verdictById.get(entry.ejercicioId);
      const uncertainBlock = input.transcription.find(
        step => step.continuityReviewFor === entry.claveEjercicio,
      );
      const cited = verdict?.evidencia ? findEvidence(verdict.evidencia) : undefined;
      // A real review pointer is useful even when a citation cannot authorize points.
      if (uncertainBlock || cited?.continuityReviewFor) {
        const target = cited?.continuityReviewFor ? cited : uncertainBlock!;
        const reason = verdict?.estado === 'PENDIENTE' && !conflicts.has(entry.ejercicioId)
          ? sanitizeText(verdict.motivo, '')
          : '';
        return buildPendingItem(entry,
          reason || 'Revisa el inicio de la hoja ' + target.pagina + '. La numeración se repite y no permite atribuir el desarrollo con certeza.',
          stepAnchor(target));
      }
      if (conflicts.has(entry.ejercicioId)) {
        return buildPendingItem(entry, 'La evaluación devolvió veredictos incompatibles para el mismo ítem.');
      }
      if (!verdict || !VALID_STATUSES.has(verdict.estado)) {
        return buildPendingItem(
          entry,
          'No se obtuvo una valoración verificable para este ítem; requiere revisión docente.',
        );
      }

      const entryKey = entry.claveEjercicio;
      const citedKey = exerciseKey(verdict.evidencia?.ejercicio);
      const allowsCitedExercise =
        citedKey === entryKey ||
        (entry.clavePadre !== null && citedKey === entry.clavePadre) ||
        citedKey === 'sin identificar';
      const citedStep =
        verdict.evidencia && allowsCitedExercise
          ? findEvidence(verdict.evidencia)
          : undefined;
      const normalizedEvidence = citedStep ? stepAnchor(citedStep) : null;
      const stepReadResult = citedStep?.lectura === 'LEGIBLE' ? cleanReadResult(citedStep.latex) : null;
      const modelReadResult = cleanReadResult(verdict.resultadoLeido);
      const readResult = modelReadResult ?? stepReadResult;

      if (verdict.estado === 'PENDIENTE') {
        return buildPendingItem(
          entry,
          sanitizeText(
            verdict.motivo,
            'El resultado requiere revisión docente.',
          ),
          normalizedEvidence,
          readResult,
        );
      }

      // Enforce server-side citation and legibility integrity (Q1):
      // never score an item without a real legible step in the transcription.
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

      const laterSameItemSteps = input.transcription
        .filter((step) =>
          !step.continuityReviewFor &&
          exerciseKey(step.ejercicio) === entryKey &&
          (step.pagina > citedStep.pagina || (step.pagina === citedStep.pagina && step.paso > citedStep.paso)),
        )
        .sort((a, b) => a.pagina - b.pagina || a.paso - b.paso);
      const finalStep = laterSameItemSteps.at(-1);
      const doubtfulClosing =
        finalStep && (finalStep.lectura === 'DUDOSA' || finalStep.latex === null)
          ? finalStep
          : undefined;
      if (doubtfulClosing) {
        return buildPendingItem(entry, 'Hay una lectura dudosa posterior que puede cambiar el resultado.',
          stepAnchor(doubtfulClosing));
      }

      if (verdict.estado !== 'INCONCLUSO' && !readResult) {
        return buildPendingItem(entry, 'El fragmento citado no contiene un resultado legible.',
          normalizedEvidence, stepReadResult);
      }

      if (verdict.estado === 'INCONCLUSO' && !input.completePages) {
        return buildPendingItem(
          entry,
          'Falta confirmar que se cargaron todas las hojas de la resolución.',
          normalizedEvidence,
          readResult,
        );
      }

      // All-or-nothing scoring by final result (Phase 1: no partial step credit).
      const points =
        criterion.puntajeMaximo === null
          ? null
          : verdict.estado === 'CORRECTO'
            ? criterion.puntajeMaximo
            : 0;

      const defaultMotivo =
        verdict.estado === 'CORRECTO'
          ? 'El resultado final es equivalente al esperado.'
          : verdict.estado === 'INCORRECTO'
            ? 'La respuesta no cumple los criterios del ejercicio.'
            : 'El desarrollo no alcanza el resultado solicitado.';

      return {
        ejercicioId: entry.ejercicioId,
        ejercicio: entry.ejercicio,
        estado: verdict.estado,
        motivo: sanitizeText(verdict.motivo, defaultMotivo),
        resultadoEsperado: criterion.resultadoEsperado,
        resultadoLeido: verdict.estado === 'INCONCLUSO' ? null : readResult,
        puntajeMaximo: criterion.puntajeMaximo,
        puntos: points,
        evidencia: normalizedEvidence,
      };
    });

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
  const total = allScored && input.maximum !== null && totals.maximum === scoreUnits(input.maximum)
    ? subtotal!.puntos : null;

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
