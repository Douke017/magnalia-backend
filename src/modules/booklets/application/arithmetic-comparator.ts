import type {
  BookletComparator,
  ComparisonInput,
  ComparisonResult,
} from './ports/booklet-pipeline.port.js';
import type { Phase1Observation } from './types/booklets.types.js';

type Rational = readonly [numerator: bigint, denominator: bigint];

function normalize(latex: string): string {
  return latex
    .replace(/\\(?:left|right|quad|qquad)\b|\\[,!; ]|[$\s]/gu, '')
    .replace(/\\(?:cdot|times)\b|[×⋅]/gu, '*')
    .replace(/\\div\b/gu, '/')
    .replaceAll('−', '-');
}

function arithmetic(latex: string): Rational | undefined {
  if (latex.length > 128) return undefined;
  let expression = latex;
  for (;;) {
    const next = expression.replace(
      /\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}/gu,
      '(($1)/($2))',
    );
    if (next === expression) break;
    expression = next;
    if (expression.length > 256) return undefined;
  }

  const tokens = expression.match(/\d{1,12}(?:\.\d{1,12})?|[()+*/-]/gu) ?? [];
  if (tokens.join('') !== expression || tokens.length > 64) return undefined;
  try {
    return new ExactCalculation(tokens).solve();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

class ExactCalculation {
  private index = 0;

  constructor(private readonly tokens: readonly string[]) {}

  solve(): Rational {
    const result = this.sum();
    if (this.index !== this.tokens.length) throw new SyntaxError();
    return result;
  }

  private sum(): Rational {
    let [a, b] = this.product();
    while (this.tokens[this.index] === '+' || this.tokens[this.index] === '-') {
      const sign = this.tokens[this.index++] === '+' ? 1n : -1n;
      const [c, d] = this.product();
      [a, b] = [a * d + sign * b * c, b * d];
    }
    return [a, b];
  }

  private product(): Rational {
    let [a, b] = this.atom();
    while (this.tokens[this.index] === '*' || this.tokens[this.index] === '/') {
      const multiply = this.tokens[this.index++] === '*';
      const [c, d] = this.atom();
      if (!multiply && c === 0n) throw new SyntaxError();
      [a, b] = multiply ? [a * c, b * d] : [a * d, b * c];
    }
    return [a, b];
  }

  private atom(): Rational {
    const token = this.tokens[this.index++];
    if (token === '(') {
      const value = this.sum();
      if (this.tokens[this.index++] !== ')') throw new SyntaxError();
      return value;
    }
    if (token === '-' || token === '+') {
      const [a, b] = this.atom();
      return [token === '-' ? -a : a, b];
    }
    if (!token || !/^\d/u.test(token)) throw new SyntaxError();
    const [integer, decimals = ''] = token.split('.');
    return [BigInt(integer + decimals), 10n ** BigInt(decimals.length)];
  }
}

function equal(a: Rational, b: Rational): boolean {
  return a[0] * b[1] === b[0] * a[1];
}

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
      estimatedScore: null,
    };
  }
}
