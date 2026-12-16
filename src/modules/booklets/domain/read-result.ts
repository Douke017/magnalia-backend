import { stripUnbalancedMathDelimiters } from '../../../common/validation/math-delimiters.js';

export function cleanReadResult(value: string | null): string | null {
  if (value === null) return null;
  // Some provider responses append an anchor, including labels with their own parentheses.
  const withoutAnchor = value.replace(
    /\s*\(\s*(?:p[aá]g(?:ina)?\.?|pasos?|ejercicio)\s*(?:[:#]\s*)?\d[\s\S]*\)\s*\.?\s*$/iu,
    '',
  );
  return stripUnbalancedMathDelimiters(withoutAnchor) || null;
}
