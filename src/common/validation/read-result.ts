import { stripUnbalancedMathDelimiters } from './math-delimiters.js';

export function cleanReadResult(value: string | null): string | null {
  if (value === null) return null;
  const withoutAnchor = value.replace(
    /\s*\(\s*(?:p[aá]g(?:ina)?\.?|pasos?|ejercicio)\s*(?:[:#]\s*)?\d[\s\S]*\)\s*\.?\s*$/iu,
    '',
  );
  return stripUnbalancedMathDelimiters(withoutAnchor) || null;
}
