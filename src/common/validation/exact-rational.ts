export type Rational = readonly [numerator: bigint, denominator: bigint];

export function normalize(latex: string): string {
  return latex
    .replace(/\\(?:left|right|quad|qquad)\b|\\[,!; ]|[$\s]/gu, '')
    .replace(/\\(?:cdot|times)\b|[×⋅]/gu, '*')
    .replace(/\\div\b/gu, '/')
    .replaceAll('−', '-');
}

export function arithmetic(latex: string): Rational | undefined {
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

export function equal(a: Rational, b: Rational): boolean {
  return a[0] * b[1] === b[0] * a[1];
}

export function parseExactScalar(source: string): Rational | undefined {
  if (source.length > 128) return;
  const expression = source.trim().replace(/^\$([^$]+)\$$/u, '$1');
  if (expression.includes('$') ||
      /\d(?:\s|\\(?:quad|qquad)\b|\\[,!; ])+\d/u.test(expression)) return;
  return arithmetic(normalize(expression));
}
