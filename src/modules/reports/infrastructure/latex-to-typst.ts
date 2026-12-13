type Formula =
  | { kind: 'symbol' | 'text'; value: string }
  | { kind: 'fraction'; numerator: Formula[]; denominator: Formula[] }
  | { kind: 'root' | 'group' | 'delimited'; value: Formula[] }
  | { kind: 'scripts'; base: Formula; sub?: Formula[]; sup?: Formula[] }
  | { kind: 'matrix'; delimiter: string | null; rows: Formula[][][] };

export type TypstFormula =
  | { kind: 'math'; items: Formula[] }
  | { kind: 'literal'; value: string };

const SYMBOLS = new Map(
  Object.entries({
    alpha: 'α',
    beta: 'β',
    gamma: 'γ',
    delta: 'δ',
    epsilon: 'ε',
    varepsilon: 'ϵ',
    theta: 'θ',
    lambda: 'λ',
    mu: 'μ',
    pi: 'π',
    rho: 'ρ',
    sigma: 'σ',
    tau: 'τ',
    phi: 'ϕ',
    varphi: 'φ',
    omega: 'ω',
    Gamma: 'Γ',
    Delta: 'Δ',
    Theta: 'Θ',
    Lambda: 'Λ',
    Pi: 'Π',
    Sigma: 'Σ',
    Omega: 'Ω',
    times: '×',
    cdot: '⋅',
    div: '÷',
    pm: '±',
    mp: '∓',
    le: '≤',
    leq: '≤',
    ge: '≥',
    geq: '≥',
    ne: '≠',
    neq: '≠',
    approx: '≈',
    equiv: '≡',
    in: '∈',
    notin: '∉',
    forall: '∀',
    exists: '∃',
    infty: '∞',
    sum: '∑',
    prod: '∏',
    int: '∫',
    partial: '∂',
    to: '→',
    rightarrow: '→',
    leftarrow: '←',
    Rightarrow: '⇒',
    Leftrightarrow: '⇔',
    ldots: '…',
    cdots: '⋯',
    vdots: '⋮',
    ddots: '⋱',
    langle: '⟨',
    rangle: '⟩',
    '{': '{',
    '}': '}',
    '%': '%',
    '|': '‖',
  }),
);

const DELIMITERS = new Map([
  ['matrix', null],
  ['smallmatrix', null],
  ['pmatrix', '('],
  ['bmatrix', '['],
  ['Bmatrix', '{'],
  ['vmatrix', '|'],
  ['Vmatrix', '‖'],
]);

export function latexToTypst(latex: string): TypstFormula {
  const source = latex.trim();
  const delimiters = [
    ['$$', '$$'],
    ['$', '$'],
    ['\\(', '\\)'],
    ['\\[', '\\]'],
  ] as const;
  const math = delimiters.find(
    ([start, end]) =>
      source.length > start.length + end.length &&
      source.startsWith(start) &&
      source.endsWith(end),
  );
  const expression = math
    ? source.slice(math[0].length, -math[1].length)
    : source;
  try {
    if (expression.length > 9000) {
      throw new SyntaxError();
    }
    const items = new LatexParser(expression).readSequence();
    return { kind: 'math', items };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: 'literal', value: source };
  }
}

class LatexParser {
  private position = 0;

  constructor(private readonly source: string) {}

  readSequence(end: readonly string[] = [], depth = 0): Formula[] {
    if (depth > 32) throw new SyntaxError();
    const items: Formula[] = [];

    while (this.position < this.source.length) {
      const next = this.source[this.position]!;
      if (
        end.some(
          (token) =>
            this.source.startsWith(token, this.position) &&
            (!/[A-Za-z]$/u.test(token) ||
              !/[A-Za-z]/u.test(
                this.source[this.position + token.length] ?? '',
              )),
        )
      )
        break;
      if (/\s/u.test(next)) {
        this.position++;
      } else if (next === '^' || next === '_') {
        this.position++;
        const last = items.pop();
        if (!last) throw new SyntaxError();
        const scripts: Extract<Formula, { kind: 'scripts' }> =
          last.kind === 'scripts'
            ? last
            : { kind: 'scripts', base: last };
        const name = next === '^' ? 'sup' : 'sub';
        if (scripts[name]) throw new SyntaxError();
        scripts[name] = this.readArgument(depth + 1);
        items.push(scripts);
      } else {
        const item = this.readAtom(depth + 1);
        if (item) items.push(item);
      }
    }
    return items;
  }

  private consume(token: string): boolean {
    if (!this.source.startsWith(token, this.position)) return false;
    this.position += token.length;
    return true;
  }

  private skipWhitespace(): void {
    while (/\s/u.test(this.source[this.position] ?? '')) this.position++;
  }

  private readArgument(depth: number): Formula[] {
    this.skipWhitespace();
    if (this.consume('{')) {
      const value = this.readSequence(['}'], depth);
      if (!this.consume('}')) throw new SyntaxError();
      return value;
    }
    const atom = this.readAtom(depth);
    if (!atom) throw new SyntaxError();
    return [atom];
  }

  private readAtom(depth: number): Formula | null {
    if (depth > 32) throw new SyntaxError();
    if (this.source.startsWith('{', this.position)) {
      return { kind: 'group', value: this.readArgument(depth) };
    }
    if (this.consume('\\')) {
      return this.readCommand(this.readCommandName(), depth);
    }

    const character = this.source[this.position++];
    if (
      !character ||
      !/^[\p{L}\p{N}\p{M}\p{Sm}.,:;()[\]!?|/'-]$/u.test(character)
    ) {
      throw new SyntaxError();
    }
    return { kind: 'symbol', value: character === '-' ? '−' : character };
  }

  private readCommandName(): string {
    const command = /^[A-Za-z]+|^[^\n]/u.exec(
      this.source.slice(this.position),
    )?.[0];
    if (!command) throw new SyntaxError();
    this.position += command.length;
    return command;
  }

  private readCommand(command: string, depth: number): Formula | null {
    const symbol = SYMBOLS.get(command);
    if (symbol) return { kind: 'symbol', value: symbol };

    switch (command) {
      case 'frac':
      case 'dfrac':
      case 'tfrac':
        return {
          kind: 'fraction',
          numerator: this.readArgument(depth + 1),
          denominator: this.readArgument(depth + 1),
        };
      case 'sqrt':
        return { kind: 'root', value: this.readArgument(depth + 1) };
      case 'text':
      case 'mathrm':
      case 'operatorname':
        return { kind: 'text', value: this.readGroupLiteral() };
      case 'left': {
        const start = this.readDelimiter();
        const value = this.readSequence(['\\right'], depth);
        if (!this.consume('\\right')) throw new SyntaxError();
        const end = this.readDelimiter();
        return { kind: 'delimited', value: [...start, ...value, ...end] };
      }
      case 'begin':
        return this.readMatrix(depth + 1);
      case ',':
      case ';':
      case ' ':
      case 'quad':
      case 'qquad':
        return { kind: 'text', value: ' ' };
      case '!':
        return null;
      default:
        throw new SyntaxError();
    }
  }

  private readDelimiter(): Formula[] {
    this.skipWhitespace();
    if (this.consume('.')) return [];
    const value = this.consume('\\')
      ? SYMBOLS.get(this.readCommandName())
      : this.source[this.position++];
    if (!value || !'()[]{}|‖⟨⟩'.includes(value)) throw new SyntaxError();
    return [{ kind: 'symbol', value: value }];
  }

  private readGroupLiteral(): string {
    this.skipWhitespace();
    const group = /^\{([^{}]*)\}/u.exec(this.source.slice(this.position));
    if (!group) throw new SyntaxError();
    this.position += group[0].length;
    return group[1]!;
  }

  private readMatrix(depth: number): Formula {
    const environment = this.readGroupLiteral();
    const delimiter = DELIMITERS.get(environment);
    if (delimiter === undefined) throw new SyntaxError();

    const end = ['&', '\\\\', '\\end'];
    const rows: Formula[][][] = [];
    let row: Formula[][] = [];
    while (true) {
      row.push(this.readSequence(end, depth));
      if (row.length > 32 || rows.length >= 32) throw new SyntaxError();
      if (this.consume('&')) continue;
      rows.push(row);
      if (row.length !== rows[0]!.length) throw new SyntaxError();
      if (this.consume('\\end')) {
        if (this.readGroupLiteral() !== environment) throw new SyntaxError();
        return { kind: 'matrix', delimiter, rows: rows };
      }
      if (!this.consume('\\\\')) throw new SyntaxError();
      row = [];
    }
  }
}
