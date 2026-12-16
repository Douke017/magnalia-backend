import { normalizeResultCriterion, type ResultCriterion } from '../domain/result-criterion.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseResultCriterion(value: unknown): ResultCriterion | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      typeof value.resultadoEsperado !== 'string') return;
  return normalizeResultCriterion(value.resultadoEsperado, value.puntajeMaximo, 'confirmed');
}

export function parseProposedResultCriterion(value: unknown): ResultCriterion | undefined {
  if (!isRecord(value) || typeof value.resultadoEsperado !== 'string') return;
  return normalizeResultCriterion(value.resultadoEsperado, value.puntajeMaximo, 'proposed');
}

export function normalizeStoredResultCriterion(value: unknown): ResultCriterion | null {
  if (!isRecord(value) || typeof value.resultadoEsperado !== 'string') return null;
  return normalizeResultCriterion(value.resultadoEsperado, value.puntajeMaximo, 'stored') ?? null;
}
