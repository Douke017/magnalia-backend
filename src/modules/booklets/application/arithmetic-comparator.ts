import { arithmetic, equal, normalize, type Rational } from '../../../common/validation/exact-rational.js';
import type {
  BookletComparator,
  ComparisonInput,
  ComparisonResult,
} from './ports/booklet-pipeline.port.js';
import type { Phase1Observation } from './types/booklets.types.js';

// Only reorder simple addends. Refer other LaTeX precedence cases
// for review when a comparison cannot be established.
function simpleSum(latex: string): string | undefined {
  return /^(?:\d+|[a-zA-Z])(?:\+(?:\d+|[a-zA-Z]))+$/u.test(latex)
    ? latex.split('+').sort().join('+')
    : undefined;
}

function equivalentExpressions(a: string, b: string): boolean {
  if (a === b) return true;
  const numberA = arithmetic(a);
  const numberB = arithmetic(b);
  if (numberA && numberB) return equal(numberA, numberB);
  const sumA = simpleSum(a);
  return sumA !== undefined && sumA === simpleSum(b);
}

function equivalent(a: string, b: string): boolean {
  const sidesA = a.split('=');
  const sidesB = b.split('=');
  return (
    sidesA.length === sidesB.length &&
    (sidesA.every((side, index) =>
      equivalentExpressions(side, sidesB[index]!),
    ) ||
      (sidesA.length === 2 &&
        equivalentExpressions(sidesA[0]!, sidesB[1]!) &&
        equivalentExpressions(sidesA[1]!, sidesB[0]!)))
  );
}

function readNumericEquality(latex: string): [Rational, Rational] | undefined {
  const sides = latex.split('=');
  if (sides.length !== 2) return undefined;
  const a = arithmetic(sides[0]!);
  const b = arithmetic(sides[1]!);
  return a && b ? [a, b] : undefined;
}

export function exerciseKey(exercise: string): string {
  const label = exercise
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/^(?:ejercicio|problema|inciso)\s+/u, '');
  return (
    /^(\d+[a-z]?(?:\.\d+[a-z]?)*)(?:$|\s*[.:)–—-]\s*|\s+)/u.exec(label)?.[1] ?? label
  );
}

export class ArithmeticComparator implements BookletComparator {
  async compare({
    reference,
    transcription,
  }: ComparisonInput): Promise<ComparisonResult> {
    const solutions = new Map<string, string[] | null>();
    for (const exercise of reference) {
      const key = exerciseKey(exercise.ejercicio);
      solutions.set(
        key,
        solutions.has(key)
          ? null
          : exercise.pasos.map(({ latex }) => normalize(latex)),
      );
    }

    const observations: Phase1Observation[] = [];
    for (const { ejercicio: exercise, pagina: page, paso: step, latex, lectura: reading } of transcription) {
      if (reading === 'DUDOSA' || latex === null) continue;
      const expression = normalize(latex).replace(/^\d+\)/u, '');
      const equality = readNumericEquality(expression);
      const ref = solutions.get(exerciseKey(exercise));

      if (equality && !equal(...equality)) {
        observations.push({
          ejercicio: exercise,
          pagina: page,
          paso: step,
          categoria: 'ERROR_SUSTENTADO',
          detalle:
            'La igualdad escrita es incorrecta: sus dos miembros numéricos se evalúan a valores distintos.',
        });
      } else if (
        !ref?.some((referenceStep) => equivalent(expression, referenceStep))
      ) {
        observations.push({
          ejercicio: exercise,
          pagina: page,
          paso: step,
          categoria: 'PROCEDIMIENTO_POR_REVISAR',
          detalle:
            ref === null
              ? 'Hay más de un ejercicio de referencia que coincide con esta etiqueta.'
              : ref
                ? 'Este paso requiere contrastar el método escrito con la solución de referencia.'
                : 'La referencia no contiene un ejercicio que se pueda asociar con esta etiqueta.',
        });
      }
    }
    return {
      model: 'aritmetica-exacta-v2',
      observations,
    };
  }
}
