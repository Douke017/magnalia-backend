import { scoreFromUnits, scoreUnits } from '../../../common/validation/score-precision.js';
import { parentExerciseKeys } from '../../exams/application/reference-identity.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import type { ModelItemVerdict } from './ports/booklet-pipeline.port.js';
import { cleanReadResult } from './read-result.js';
import { evidenceExerciseKey, indexTranscriptionEvidence } from './transcription-evidence.js';
import {
  RESULT_ASSESSMENT_STATUSES,
  type ResultAssessment,
  type ResultAssessmentItem,
  type TranscribedStep,
} from './types/booklets.types.js';

const VALID_STATUSES = new Set<string>(RESULT_ASSESSMENT_STATUSES);

function sanitizeText(raw: string | null | undefined, fallback: string, max = 600): string {
  const clean = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!clean) return fallback;
  return Array.from(clean).slice(0, max).join('');
}

function normalizeEvidenceText(text: string | null): string {
  return (cleanReadResult(text) ?? '').normalize('NFC').replace(/\s+/gu, ' ');
}

function stepAnchor(step: TranscribedStep) {
  return { pagina: step.pagina, paso: step.paso, ejercicio: step.ejercicio };
}

function buildPendingItem(
  entry: ReferenceEntry,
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
  readonly reference: readonly ReferenceEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly verdicts: readonly ModelItemVerdict[];
  readonly referenceId: string;
  readonly version: number;
  readonly maximum: number | null;
  readonly completePages: boolean;
}): { readonly assessment: ResultAssessment; readonly total: number | null } {
  const parents = parentExerciseKeys(input.reference);
  const referenceKeys = input.reference.map((entry) => entry.claveEjercicio);
  const exerciseKey = (label: string | undefined) => evidenceExerciseKey(label, referenceKeys);
  const findEvidence = indexTranscriptionEvidence(input.transcription, referenceKeys);
  const verdictById = new Map<string, ModelItemVerdict>();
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
    .filter((entry) => !parents.has(entry.claveEjercicio))
    .map((entry): ResultAssessmentItem => {
      const criterion = entry.criterioResultado;
      if (!criterion || !criterion.resultadoEsperado.trim()) {
        return buildPendingItem(
          entry,
          'El ítem requiere un resultado esperado confirmado.',
        );
      }

      const verdict = verdictById.get(entry.ejercicioId);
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
          'Falta confirmar que se cargaron todas las hojas del cuadernillo.',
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
            ? 'El resultado final no coincide con el esperado.'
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
