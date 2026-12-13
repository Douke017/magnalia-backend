import { equal, normalize, parseExactScalar, type Rational } from './exact-rational.js';

type Polynomial = readonly bigint[];

export function stripAnswerFormatting(source: string): string {
  return source.trim()
    .replace(/^\$\$([^$]+)\$\$$|^\$([^$]+)\$$|^\\\(([\s\S]+)\\\)$|^\\\[([\s\S]+)\\\]$/u, '$1$2$3$4')
    .trim().replace(/^\\boxed\{([\s\S]*)\}$|^\[([\s\S]*)\]$/u, '$1$2')
    .replace(/\\text\{\}/gu, '').trim();
}

export function parseExponential(source: string): Rational | undefined {
  if (/\d(?:\s|\\[,!; ])+\d/u.test(source)) return;
  const expression = normalize(stripAnswerFormatting(source)).replace(/\\(?:mathrm|operatorname)\{(e|exp)\}/gu, '$1');
  const exponent = /^(?:e\^\{(.+)\}|e\^\((.+)\)|e\^([+-]?\d+)|(?:\\)?exp\((.+)\))$/u.exec(expression);
  if (exponent) return parseExactScalar(exponent[1] ?? exponent[2] ?? exponent[3] ?? exponent[4]!);
  if (expression === 'e') return [1n, 1n];
  if (expression === '1') return [0n, 1n];
}

export function parseAssignment(source: string): { name: string; value: Rational } | undefined {
  const match = /^([a-zA-Z][a-zA-Z0-9]{0,15})\s*=(?!=)\s*(.+)$/u.exec(stripAnswerFormatting(source));
  if (!match) return;
  const value = parseExactScalar(match[2]!);
  if (value) return { name: match[1]!, value };
}

export function parseDomain(source: string): Rational[] | undefined {
  const expression = normalize(stripAnswerFormatting(source));
  if (/^(?:\\mathbb\{R\}|ℝ|R)$/u.test(expression)) return [];
  const parts = /^(?:\\mathbb\{R\}|ℝ|R)(?:-|\\setminus|∖)\\?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\\?\}$/u.exec(expression);
  if (!parts) return;
  const excluded: Rational[] = [];
  for (const part of parts[1]!.replace(/\\$/u, '').split(',')) {
    const value = parseExactScalar(part);
    if (!value || excluded.length >= 12) return;
    if (!excluded.some((existing) => equal(existing, value))) excluded.push(value);
  }
  return excluded;
}

export function equalDomain(left: readonly Rational[], right: readonly Rational[]): boolean {
  return left.length === right.length && left.every((value) => right.some((other) => equal(value, other)));
}

function trim(coefficients: bigint[]): bigint[] {
  while (coefficients.length > 1 && coefficients.at(-1) === 0n) coefficients.pop();
  return coefficients;
}

function multiply(left: Polynomial, right: Polynomial): bigint[] {
  const result = Array<bigint>(left.length + right.length - 1).fill(0n);
  left.forEach((a, i) => right.forEach((b, j) => { result[i + j] = result[i + j]! + a * b; }));
  return trim(result);
}

// The verifier only needs bounded one-variable polynomials with integer
// coefficients. A quotient adds rational coefficients without rounding.
function parsePolynomial(source: string, variable: string): Polynomial | undefined {
  const tokens = source.replace(/\^\{([0-4])\}/gu, '^$1').match(/\d{1,9}|[a-zA-Z]|[()+*^-]/gu) ?? [];
  if (tokens.length > 48 || tokens.join('') !== source.replace(/\^\{([0-4])\}/gu, '^$1')) return;
  let cursor = 0;
  const atom = (): Polynomial => {
    const token = tokens[cursor++];
    if (token === variable) return [0n, 1n];
    if (token && /^\d+$/u.test(token)) return [BigInt(token)];
    if (token === '(') {
      const result = sum();
      if (tokens[cursor++] === ')') return result;
    }
    throw new SyntaxError();
  };
  const power = (): Polynomial => {
    const base = atom();
    if (tokens[cursor] !== '^') return base;
    cursor++;
    const exponent = tokens[cursor++];
    if (!exponent || !/^[0-4]$/u.test(exponent)) throw new SyntaxError();
    let result: Polynomial = [1n];
    for (let index = 0; index < Number(exponent); index++) result = multiply(result, base);
    if (result.length > 5) throw new SyntaxError();
    return result;
  };
  const product = (): Polynomial => {
    const sign = tokens[cursor] === '-' ? -1n : 1n;
    if (tokens[cursor] === '-' || tokens[cursor] === '+') cursor++;
    let result = power().map((coefficient) => sign * coefficient);
    while (tokens[cursor] === '*' || tokens[cursor] === '(' || tokens[cursor] === variable) {
      if (tokens[cursor] === '*') cursor++;
      result = multiply(result, power());
      if (result.length > 5) throw new SyntaxError();
    }
    return result;
  };
  const sum = (): Polynomial => {
    let result = product();
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const sign = tokens[cursor++] === '+' ? 1n : -1n;
      const right = product();
      result = trim(Array.from({ length: Math.max(result.length, right.length) },
        (_, index) => (result[index] ?? 0n) + sign * (right[index] ?? 0n)));
    }
    return result;
  };
  try {
    const result = sum();
    if (cursor === tokens.length) return result;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export interface RationalFunction {
  readonly numerator: Polynomial;
  readonly denominator: Polynomial;
}

function isSingleTerm(source: string): boolean {
  if (/^[+-]?(?:\d+|[a-zA-Z])$/u.test(source)) return true;
  const term = source.replace(/^[+-]/u, '');
  if (term[0] !== '(') return false;
  let depth = 1;
  for (let index = 1; index < term.length; index++) {
    if (term[index] === '(') depth++;
    if (term[index] === ')' && --depth === 0) return index === term.length - 1;
  }
  return false;
}

export function parseRationalFunction(source: string, variable: string): RationalFunction | undefined {
  if (source.length > 128 || /\d(?:\s|\\[,!; ])+\d/u.test(source)) return;
  const expression = normalize(stripAnswerFormatting(source));
  const latexFraction = /^\\[dt]?frac\{((?:[^{}]|\{[^{}]*\})+)\}\{((?:[^{}]|\{[^{}]*\})+)\}$/u.exec(expression);
  const sides = latexFraction ? [latexFraction[1]!, latexFraction[2]!] : expression.split('/');
  if (sides.length > 2) return;
  if (!latexFraction && sides.length === 2 && !sides.every(isSingleTerm)) return;
  const numerator = parsePolynomial(sides[0]!, variable);
  const denominator = parsePolynomial(sides[1] ?? '1', variable);
  if (numerator && denominator && denominator.some((coefficient) => coefficient !== 0n)) {
    return { numerator, denominator };
  }
}

export function equalFunction(left: RationalFunction, right: RationalFunction): boolean {
  const a = multiply(left.numerator, right.denominator);
  const b = multiply(right.numerator, left.denominator);
  return a.length === b.length && a.every((coefficient, index) => coefficient === b[index]);
}

export function definedOnDomain({ denominator }: RationalFunction, excluded: readonly Rational[]): boolean {
  let remaining = [...denominator];
  for (const [numerator, divisor] of excluded) {
    while (remaining.length > 1) {
      const degree = remaining.length - 1;
      const quotient = Array<bigint>(degree).fill(0n);
      // Divide by (x - numerator/divisor), keeping a common integer scale.
      quotient[degree - 1] = remaining[degree]! * divisor ** BigInt(degree - 1);
      for (let index = degree - 2; index >= 0; index--) {
        quotient[index] = remaining[index + 1]! * divisor ** BigInt(degree - 1) +
          quotient[index + 1]! * numerator / divisor;
      }
      if (remaining[0]! * divisor ** BigInt(degree) + quotient[0]! * numerator !== 0n) break;
      remaining = quotient;
    }
  }
  if (remaining.length === 1) return true;
  if (remaining.length === 3) {
    const [c, b, a] = remaining as [bigint, bigint, bigint];
    return b * b - 4n * a * c < 0n;
  }
  return false;
}
