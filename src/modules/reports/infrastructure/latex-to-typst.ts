export type Formula =
  | { kind: 'symbol' | 'text'; value: string }
  | { kind: 'fraction'; numerator: Formula[]; denominator: Formula[] }
  | { kind: 'root'; value: Formula[]; index?: Formula[] }
  | { kind: 'group' | 'delimited'; value: Formula[] }
  | {
      kind: 'accent';
      accent: 'overline' | 'underline' | 'hat' | 'vec' | 'bar' | 'cancel' | 'tilde' | 'dot' | 'ddot';
      value: Formula[];
    }
  | { kind: 'scripts'; base: Formula; sub?: Formula[]; sup?: Formula[] }
  | { kind: 'matrix'; delimiter: string | null; rows: Formula[][][] }
  | { kind: 'cases'; rows: Formula[][][] };

export type TypstFormula =
  | { kind: 'math'; items: Formula[] }
  | { kind: 'literal'; value: string };

export type RichContent =
  | { kind: 'math'; items: Formula[] }
  | { kind: 'literal'; value: string }
  | {
      kind: 'rich';
      segments: (
        | { kind: 'prose'; value: string }
        | { kind: 'math'; items: Formula[] }
      )[];
    };

const SYMBOLS = new Map(
  Object.entries({
    alpha: 'α',
    beta: 'β',
    gamma: 'γ',
    delta: 'δ',
    epsilon: 'ε',
    varepsilon: 'ϵ',
    zeta: 'ζ',
    eta: 'η',
    theta: 'θ',
    vartheta: 'ϑ',
    iota: 'ι',
    kappa: 'κ',
    lambda: 'λ',
    mu: 'μ',
    nu: 'ν',
    xi: 'ξ',
    pi: 'π',
    rho: 'ρ',
    sigma: 'σ',
    tau: 'τ',
    upsilon: 'υ',
    phi: 'ϕ',
    varphi: 'φ',
    chi: 'χ',
    psi: 'ψ',
    omega: 'ω',
    Gamma: 'Γ',
    Delta: 'Δ',
    Theta: 'Θ',
    Lambda: 'Λ',
    Xi: 'Ξ',
    Pi: 'Π',
    Sigma: 'Σ',
    Phi: 'Φ',
    Psi: 'Ψ',
    Omega: 'Ω',
    times: '×',
    cdot: '⋅',
    div: '÷',
    pm: '±',
    mp: '∓',
    lt: '<',
    gt: '>',
    mid: '∣',
    colon: ':',
    le: '≤',
    leq: '≤',
    ge: '≥',
    geq: '≥',
    ne: '≠',
    neq: '≠',
    approx: '≈',
    equiv: '≡',
    sim: '∼',
    simeq: '≃',
    cong: '≅',
    propto: '∝',
    in: '∈',
    notin: '∉',
    ni: '∋',
    subset: '⊂',
    subseteq: '⊆',
    supset: '⊃',
    supseteq: '⊇',
    cup: '∪',
    cap: '∩',
    setminus: '∖',
    emptyset: '∅',
    varnothing: '∅',
    forall: '∀',
    exists: '∃',
    nexists: '∄',
    infty: '∞',
    checkmark: '✓',
    sum: '∑',
    prod: '∏',
    int: '∫',
    iint: '∬',
    iiint: '∭',
    oint: '∮',
    partial: '∂',
    nabla: '∇',
    to: '→',
    odot: '⊙',
    downarrow: '↓',
    nearrow: '↗',
    searrow: '↘',
    rightarrow: '→',
    longrightarrow: '⟶',
    leftarrow: '←',
    longleftarrow: '⟵',
    leftrightarrow: '↔',
    mapsto: '↦',
    Rightarrow: '⇒',
    implies: '⇒',
    Leftarrow: '⇐',
    impliedby: '⇐',
    Leftrightarrow: '⇔',
    iff: '⇔',
    ldots: '…',
    dots: '…',
    cdots: '⋯',
    vdots: '⋮',
    ddots: '⋱',
    langle: '⟨',
    rangle: '⟩',
    lfloor: '⌊',
    rfloor: '⌋',
    lceil: '⌈',
    rceil: '⌉',
    lvert: '|',
    rvert: '|',
    lVert: '‖',
    rVert: '‖',
    perp: '⊥',
    parallel: '∥',
    angle: '∠',
    degree: '°',
    circ: '∘',
    ast: '∗',
    star: '⋆',
    bullet: '•',
    oplus: '⊕',
    otimes: '⊗',
    ell: 'ℓ',
    prime: '′',
    neg: '¬',
    lnot: '¬',
    wedge: '∧',
    land: '∧',
    lor: '∨',
    therefore: '∴',
    because: '∵',
    longleftrightarrow: '⟷',
    Longleftrightarrow: '⟺',
    longmapsto: '⟼',
    hookrightarrow: '↪',
    backslash: '∖',
    smallsetminus: '∖',
    nsubseteq: '⊈',
    subsetneq: '⊊',
    supsetneq: '⊋',
    triangle: '△',
    '*': '∗',
    '{': '{',
    '}': '}',
    '%': '%',
    '$': '$',
    '&': '&',
    _: '_',
    '#': '#',
    '|': '‖',
  }),
);

const OPERATORS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'ln',
  'log',
  'exp',
  'lim',
  'limsup',
  'liminf',
  'det',
  'dim',
  'max',
  'min',
  'sup',
  'inf',
  'arg',
  'deg',
  'gcd',
  'mod',
  'ker',
  'rank',
  'tr',
  'dom',
  'Dom',
  'sen',
  'tg',
  'cotg',
  'arcsen',
  'arctg',
  'arcctg',
  'arccot',
  'cosec',
  'rango',
  'Rango',
  'rg',
  'Rg',
  'traza',
  'adj',
  'Adj',
  'Im',
  'Re',
  'Nul',
  'nul',
  'Ind',
]);

const BLACKBOARD = new Map(
  Object.entries({
    C: 'ℂ',
    H: 'ℍ',
    N: 'ℕ',
    P: 'ℙ',
    Q: 'ℚ',
    R: 'ℝ',
    Z: 'ℤ',
  }),
);

const DELIMITERS = new Map<string, string | null>([
  ['matrix', null],
  ['smallmatrix', null],
  ['pmatrix', '('],
  ['bmatrix', '['],
  ['Bmatrix', '{'],
  ['vmatrix', '|'],
  ['Vmatrix', '‖'],
  ['cases', '{'],
  ['aligned', null],
  ['align', null],
  ['align*', null],
  ['gathered', null],
  ['array', null],
]);

const FLEXIBLE_ENVIRONMENTS = new Set([
  'cases',
  'aligned',
  'align',
  'align*',
  'gathered',
  'array',
]);

const IGNORED_MODIFIERS = new Set([
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'scriptscriptstyle',
  'limits',
  'nolimits',
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'Bigl',
  'Bigr',
  'biggl',
  'biggr',
  'Biggl',
  'Biggr',
  'middle',
  '!',
  'relax',
  'allowbreak',
  'nonumber',
  'notag',
]);

const SPACE_COMMANDS = new Set([',', ';', ':', ' ', 'quad', 'qquad', 'enspace', 'thinspace']);

const STYLE_WRAPPERS = new Set([
  'mathbf',
  'mathit',
  'mathcal',
  'mathfrak',
  'mathsf',
  'mathtt',
  'boldsymbol',
  'bm',
  'boxed',
  'textnormal',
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

export function latexToRichTypst(
  source: string,
  defaultMode: 'math' | 'prose' = 'math',
): RichContent {
  const trimmed = source.trim();
  if (!trimmed) return { kind: 'literal', value: '' };

  const pattern = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/gu;
  const matches = [...trimmed.matchAll(pattern)];

  if (matches.length === 0) {
    if (
      defaultMode === 'prose' ||
      (!/[\\$^_{}=]/u.test(trimmed) && /\p{L}{2,}\s+\p{L}{2,}/u.test(trimmed))
    ) {
      return { kind: 'literal', value: trimmed };
    }
    return latexToTypst(trimmed);
  }

  // Entire string is a single math block
  if (matches.length === 1 && matches[0]!.index === 0 && matches[0]![0].length === trimmed.length) {
    return latexToTypst(trimmed);
  }

  const segments: (
    | { kind: 'prose'; value: string }
    | { kind: 'math'; items: Formula[] }
  )[] = [];
  let cursor = 0;

  for (const match of matches) {
    const start = match.index ?? 0;
    if (start > cursor) {
      const prose = trimmed.slice(cursor, start);
      if (prose) segments.push({ kind: 'prose', value: prose });
    }
    const inner = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
    const parsed = latexToTypst(inner);
    if (parsed.kind === 'math' && parsed.items.length > 0) {
      segments.push({ kind: 'math', items: parsed.items });
    } else {
      segments.push({ kind: 'prose', value: inner.trim() });
    }
    cursor = start + match[0].length;
  }

  if (cursor < trimmed.length) {
    const trailing = trimmed.slice(cursor);
    if (trailing) segments.push({ kind: 'prose', value: trailing });
  }

  return segments.length > 0 ? { kind: 'rich', segments } : { kind: 'literal', value: trimmed };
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

  private readOptionalBracket(depth: number): Formula[] | undefined {
    this.skipWhitespace();
    if (!this.consume('[')) return undefined;
    const value = this.readSequence([']'], depth);
    if (!this.consume(']')) throw new SyntaxError();
    return value;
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
    if (!character) {
      throw new SyntaxError();
    }
    if (character === '~') {
      return { kind: 'text', value: ' ' };
    }
    if (character === '*') {
      return { kind: 'symbol', value: '∗' };
    }
    if (/^["“”‘’«»`¿¡@]$/u.test(character)) {
      return { kind: 'text', value: character };
    }
    if (!/^[\p{L}\p{N}\p{M}\p{Sm}.,:;()[\]!?|/'°%-]$/u.test(character)) {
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

    if (OPERATORS.has(command)) {
      return { kind: 'text', value: command };
    }

    if (IGNORED_MODIFIERS.has(command)) {
      return null;
    }

    if (SPACE_COMMANDS.has(command)) {
      return { kind: 'text', value: ' ' };
    }

    if (STYLE_WRAPPERS.has(command)) {
      return { kind: 'group', value: this.readArgument(depth + 1) };
    }

    switch (command) {
      case 'frac':
      case 'dfrac':
      case 'tfrac':
      case 'cfrac':
        return {
          kind: 'fraction',
          numerator: this.readArgument(depth + 1),
          denominator: this.readArgument(depth + 1),
        };
      case 'sqrt': {
        const index = this.readOptionalBracket(depth + 1);
        const value = this.readArgument(depth + 1);
        return index ? { kind: 'root', value, index } : { kind: 'root', value };
      }
      case 'phantom': {
        const padding = this.readGroupLiteral();
        if (!/^[+\-0-9a-zA-Z^ ]{1,32}$/u.test(padding)) throw new SyntaxError();
        return { kind: 'text', value: ' '.repeat(padding.length) };
      }
      case 'text':
      case 'textbf':
      case 'textit':
      case 'emph':
      case 'mathrm':
      case 'operatorname':
      case 'mbox':
        return { kind: 'text', value: this.readBalancedGroupLiteral() };
      case 'textcolor':
        this.readBalancedGroupLiteral();
        return { kind: 'group', value: this.readArgument(depth + 1) };
      case 'mathbb': {
        const letters = this.readGroupLiteral().trim();
        const mapped = Array.from(letters)
          .map((ch) => BLACKBOARD.get(ch) ?? ch)
          .join('');
        return { kind: 'text', value: mapped };
      }
      case 'underline':
        return { kind: 'accent', accent: 'underline', value: this.readArgument(depth + 1) };
      case 'overline':
        return { kind: 'accent', accent: 'overline', value: this.readArgument(depth + 1) };
      case 'bar':
        return { kind: 'accent', accent: 'bar', value: this.readArgument(depth + 1) };
      case 'hat':
      case 'widehat':
        return { kind: 'accent', accent: 'hat', value: this.readArgument(depth + 1) };
      case 'tilde':
      case 'widetilde':
        return { kind: 'accent', accent: 'tilde', value: this.readArgument(depth + 1) };
      case 'dot':
        return { kind: 'accent', accent: 'dot', value: this.readArgument(depth + 1) };
      case 'ddot':
        return { kind: 'accent', accent: 'ddot', value: this.readArgument(depth + 1) };
      case 'cancel':
      case 'bcancel':
      case 'xcancel':
      case 'sout':
        return { kind: 'accent', accent: 'cancel', value: this.readArgument(depth + 1) };
      case 'vec':
      case 'overrightarrow':
        return { kind: 'accent', accent: 'vec', value: this.readArgument(depth + 1) };
      case 'overset': {
        const sup = this.readArgument(depth + 1);
        const base = this.readArgument(depth + 1);
        return { kind: 'scripts', base: { kind: 'group', value: base }, sup };
      }
      case 'underset': {
        const sub = this.readArgument(depth + 1);
        const base = this.readArgument(depth + 1);
        return { kind: 'scripts', base: { kind: 'group', value: base }, sub };
      }
      case 'xrightarrow':
      case 'xleftarrow': {
        const sub = this.readOptionalBracket(depth + 1);
        const sup = this.readArgument(depth + 1);
        return {
          kind: 'scripts',
          base: { kind: 'symbol', value: command === 'xrightarrow' ? '⟶' : '⟵' },
          ...(sub ? { sub } : {}),
          sup,
        };
      }
      case 'overbrace':
      case 'underbrace':
        return { kind: 'group', value: this.readArgument(depth + 1) };
      case 'not':
        return this.readNegatedAtom(depth + 1);
      case 'left': {
        const start = this.readDelimiter();
        const value = this.readSequence(['\\right'], depth);
        if (!this.consume('\\right')) throw new SyntaxError();
        const end = this.readDelimiter();
        return { kind: 'delimited', value: [...start, ...value, ...end] };
      }
      case 'begin':
        return this.readMatrix(depth + 1);
      case '\\':
        return { kind: 'text', value: ' ; ' };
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
    if (!value || !'()[]{}|‖⟨⟩⌊⌋⌈⌉'.includes(value)) throw new SyntaxError();
    return [{ kind: 'symbol', value }];
  }

  private readGroupLiteral(): string {
    this.skipWhitespace();
    const group = /^\{([^{}]*)\}/u.exec(this.source.slice(this.position));
    if (!group) throw new SyntaxError();
    this.position += group[0].length;
    return group[1]!;
  }

  private readBalancedGroupLiteral(): string {
    this.skipWhitespace();
    if (!this.consume('{')) throw new SyntaxError();
    const start = this.position;
    let depth = 1;
    while (this.position < this.source.length && depth > 0) {
      const ch = this.source[this.position++]!;
      if (ch === '\\' && this.position < this.source.length) {
        this.position++;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth !== 0) throw new SyntaxError();
    return this.source.slice(start, this.position - 1);
  }

  private readNegatedAtom(depth: number): Formula {
    this.skipWhitespace();
    const negatedMap: Record<string, string> = {
      '=': '≠',
      '<': '≮',
      '>': '≯',
      '\\in': '∉',
      '\\exists': '∄',
      '\\subset': '⊄',
      '\\subseteq': '⊈',
      '\\equiv': '≢',
    };
    for (const [token, replacement] of Object.entries(negatedMap)) {
      if (
        this.source.startsWith(token, this.position) &&
        (!/[A-Za-z]$/u.test(token) || !/[A-Za-z]/u.test(this.source[this.position + token.length] ?? ''))
      ) {
        this.position += token.length;
        return { kind: 'symbol', value: replacement };
      }
    }
    return { kind: 'accent', accent: 'cancel', value: this.readArgument(depth) };
  }

  private readMatrix(depth: number): Formula {
    const environment = this.readGroupLiteral();
    const delimiter = DELIMITERS.get(environment);
    if (delimiter === undefined) throw new SyntaxError();
    if (environment === 'array') {
      // Consume column spec like {cc} or {l|r}
      this.readGroupLiteral();
    }
    const flexible = FLEXIBLE_ENVIRONMENTS.has(environment);

    const end = ['&', '\\\\', '\\end'];
    const rows: Formula[][][] = [];
    let row: Formula[][] = [];
    while (true) {
      row.push(this.readSequence(end, depth));
      if (row.length > 32 || rows.length >= 32) throw new SyntaxError();
      if (this.consume('&')) continue;
      rows.push(row);
      if (!flexible && row.length !== rows[0]!.length) throw new SyntaxError();
      if (this.consume('\\end')) {
        if (this.readGroupLiteral() !== environment) throw new SyntaxError();
        if (environment === 'cases') {
          return { kind: 'cases', rows };
        }
        if (flexible) {
          const maxCols = Math.max(...rows.map((r) => r.length));
          for (const r of rows) {
            while (r.length < maxCols) r.push([]);
          }
        }
        return { kind: 'matrix', delimiter, rows };
      }
      if (!this.consume('\\\\')) throw new SyntaxError();
      this.skipWhitespace();
      if (flexible && this.source.startsWith('\\end', this.position)) {
        this.consume('\\end');
        if (this.readGroupLiteral() !== environment) throw new SyntaxError();
        if (environment === 'cases') {
          return { kind: 'cases', rows };
        }
        const maxCols = Math.max(...rows.map((r) => r.length));
        for (const r of rows) {
          while (r.length < maxCols) r.push([]);
        }
        return { kind: 'matrix', delimiter, rows };
      }
      row = [];
    }
  }
}
