import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type {
  StepRegion,
  TranscribedStep,
} from './booklet-evaluation.types.js';

type Reading = Pick<
  TranscribedStep,
  'ejercicio' | 'latex' | 'region' | 'lectura'
>;

// Accept changes only inside simple radicals and exact repetitions of
// their bodies in parentheses (e.g. after rationalising a numerator).
const radical = /\\sqrt\{([^{}]*)\}/gu;
const power = /([a-zA-Z0-9])\^\d(?!\d)/gu;

function compact(source: string): string {
  return source.replace(/\s+/gu, '').replace(/\^\{(\d)\}(?!\d)/gu, '^$1');
}

function skeleton(latex: string): string {
  const source = compact(latex);
  const bodies = new Set(
    Array.from(source.matchAll(radical), (match) => match[1]),
  );
  return source
    .replace(
      radical,
      (_, body: string) => '\\sqrt{' + body.replace(power, '$1') + '}',
    )
    .replace(/\(([^()]*)\)/gu, (group: string, body: string) =>
      bodies.has(body) ? '(' + body.replace(power, '$1') + ')' : group,
    );
}

export function needsRadicalReview(step: Reading): boolean {
  return (
    step.lectura === 'LEGIBLE' &&
    !!step.region &&
    !!step.latex &&
    skeleton(step.latex) !== compact(step.latex)
  );
}

function overlaps(a: StepRegion, b: StepRegion): boolean {
  const width = Math.min(a.x + a.ancho, b.x + b.ancho) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.alto, b.y + b.alto) - Math.max(a.y, b.y);
  return (
    width > 0 &&
    height > 0 &&
    width * height >= 0.5 * Math.max(a.ancho * a.alto, b.ancho * b.alto)
  );
}

export function matchingRadicalLine(
  source: Reading,
  candidates: readonly Reading[],
): string | undefined {
  if (!source.latex || !source.region) return;
  const expected = skeleton(source.latex);
  const bounds = source.region;
  const item = exerciseIdentity(source.ejercicio);
  const matches: string[] = [];
  for (const candidate of candidates) {
    if (
      candidate.lectura !== 'LEGIBLE' ||
      !candidate.region ||
      !candidate.latex ||
      !overlaps(bounds, candidate.region)
    )
      continue;

    // A crop can repeat a printed inciso as part of the formula. Strip
    // only a redundant prefix whose letter and exercise are both known.
    let latex = candidate.latex;
    const prefix = /^([a-z])\)\s+/iu.exec(latex);
    if (
      prefix &&
      item.parentKey &&
      !item.ambiguous &&
      item.key === item.parentKey + prefix[1]!.toLowerCase() &&
      exerciseIdentity(candidate.ejercicio).key === item.key &&
      !source.latex.startsWith(prefix[0].trim())
    ) {
      latex = latex.slice(prefix[0].length);
    }
    if (skeleton(latex) === expected) matches.push(latex);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export function sameReading(a: string, b: string): boolean {
  return compact(a) === compact(b);
}
