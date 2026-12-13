import type { ResultCriterion } from './types/exams.types.js';

const MAX_EXPECTED_RESULT_LENGTH = 512;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidMaximum(value: unknown): value is number | null {
  if (value === null) {
    return true;
  }
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1000
  );
}

export function parseResultCriterion(
  value: unknown,
): ResultCriterion | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 2) {
    return undefined;
  }
  if (typeof value.resultadoEsperado !== 'string') {
    return undefined;
  }
  const expected = value.resultadoEsperado.trim();
  const expectedLength = Array.from(expected).length;
  if (expectedLength < 1 || expectedLength > MAX_EXPECTED_RESULT_LENGTH) {
    return undefined;
  }
  if (!isValidMaximum(value.puntajeMaximo)) {
    return undefined;
  }
  return {
    resultadoEsperado: expected,
    puntajeMaximo: value.puntajeMaximo,
  };
}

export function parseProposedResultCriterion(
  value: unknown,
): ResultCriterion | undefined {
  if (!isRecord(value) || typeof value.resultadoEsperado !== 'string') {
    return undefined;
  }
  const rawMax = value.puntajeMaximo;
  const puntajeMaximo =
    typeof rawMax === 'number' &&
    Number.isFinite(rawMax) &&
    rawMax > 0 &&
    rawMax <= 1000
      ? Math.round(rawMax * 100) / 100
      : null;
  return parseResultCriterion({
    resultadoEsperado: value.resultadoEsperado,
    puntajeMaximo,
  });
}

export function normalizeStoredResultCriterion(
  value: unknown,
): ResultCriterion | null {
  return parseProposedResultCriterion(value) ?? null;
}
