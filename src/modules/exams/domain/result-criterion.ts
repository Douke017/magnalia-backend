import { stripUnbalancedMathDelimiters } from '../../../common/validation/math-delimiters.js';
import { isScoreMaximum } from '../../../common/validation/score-precision.js';

export interface ResultCriterion {
  readonly resultadoEsperado: string;
  readonly puntajeMaximo: number | null;
}

type CriterionOrigin = 'proposed' | 'confirmed' | 'stored';

function isMaximumInRange(maximum: unknown): maximum is number {
  return typeof maximum === 'number' && Number.isFinite(maximum)
    && maximum > 0 && maximum <= 1000;
}

export function normalizeResultCriterion(
  result: string,
  maximum: unknown,
  origin: CriterionOrigin,
): ResultCriterion | undefined {
  const expected = stripUnbalancedMathDelimiters(result);
  if (expected.length === 0 || Array.from(expected).length > 512) return;

  if (origin === 'proposed') {
    const rounded = isMaximumInRange(maximum) ? Math.round(maximum * 100) / 100 : null;
    return { resultadoEsperado: expected, puntajeMaximo: isScoreMaximum(rounded) ? rounded : null };
  }
  if (maximum === null || (isMaximumInRange(maximum) && (origin === 'stored' || isScoreMaximum(maximum)))) {
    return { resultadoEsperado: expected, puntajeMaximo: maximum };
  }
}
