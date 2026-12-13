import { parentExerciseKeys } from '../../exams/application/reference-identity.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import type { ModelItemVerdict } from './ports/booklet-pipeline.port.js';
import {
  RESULT_ASSESSMENT_STATUSES,
  type ResultAssessment,
  type ResultAssessmentItem,
  type TranscribedStep,
} from './types/booklets.types.js';

const VALID_STATUSES = new Set<string>(RESULT_ASSESSMENT_STATUSES);

function roundPoints(value: number): number {
  return Math.round(value * 100) / 100;
}

function sanitizeText(raw: string | null | undefined, fallback: string, max = 300): string {
  const clean = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!clean) return fallback;
  return Array.from(clean).slice(0, max).join('');
}

function resolveCitedStep(
  evidence: ModelItemVerdict['evidencia'],
  transcription: readonly TranscribedStep[],
): TranscribedStep | undefined {
  if (!evidence) return undefined;
  const byPageAndStep = transcription.filter(
    (s) => s.pagina === evidence.pagina && s.paso === evidence.paso,
  );
  if (byPageAndStep.length === 0) return undefined;
  if (byPageAndStep.length === 1) return byPageAndStep[0];
  if (evidence.ejercicio) {
    const exact = byPageAndStep.find(
      (s) => s.ejercicio.trim().toLowerCase() === evidence.ejercicio!.trim().toLowerCase(),
    );
    if (exact) return exact;
  }
  return byPageAndStep[0];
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
  const verdictById = new Map(
    input.verdicts
      .filter((v) => v.ejercicioId.length > 0)
      .map((v) => [v.ejercicioId, v]),
  );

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
      if (!verdict || !VALID_STATUSES.has(verdict.estado)) {
        return buildPendingItem(
          entry,
          'No se obtuvo una valoración verificable para este ítem; requiere revisión docente.',
        );
      }

      const citedStep = resolveCitedStep(verdict.evidencia, input.transcription);
      const normalizedEvidence = citedStep
        ? {
            pagina: citedStep.pagina,
            paso: citedStep.paso,
            ejercicio: citedStep.ejercicio,
          }
        : null;
      const readResult = verdict.resultadoLeido
        ? sanitizeText(verdict.resultadoLeido, '', 200) || null
        : null;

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
          readResult,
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
        (verdict.estado === 'INCORRECTO' || verdict.estado === 'INCONCLUSO') &&
        !input.completePages &&
        !readResult
      ) {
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
            ? roundPoints(criterion.puntajeMaximo)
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
        resultadoLeido: readResult ?? citedStep.latex,
        puntajeMaximo: criterion.puntajeMaximo,
        puntos: points,
        evidencia: normalizedEvidence,
      };
    });

  const scoredItems = items.filter(
    (item) => item.puntos !== null && item.puntajeMaximo !== null,
  );
  const subtotal =
    scoredItems.length > 0
      ? {
          puntos: roundPoints(
            scoredItems.reduce((sum, item) => sum + item.puntos!, 0),
          ),
          puntajeMaximo: roundPoints(
            scoredItems.reduce((sum, item) => sum + item.puntajeMaximo!, 0),
          ),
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
  const total = allScored ? subtotal!.puntos : null;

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
