type Formula =
  | { tipo: 'simbolo' | 'texto'; valor: string }
  | { tipo: 'fraccion'; numerador: Formula[]; denominador: Formula[] }
  | { tipo: 'raiz' | 'grupo' | 'delimitado'; valor: Formula[] }
  | { tipo: 'scripts'; base: Formula; sub?: Formula[]; sup?: Formula[] }
  | { tipo: 'matriz'; delimitador: string | null; filas: Formula[][][] };

export type FormulaTypst =
  | { tipo: 'matematica'; elementos: Formula[] }
  | { tipo: 'literal'; valor: string };

const SIMBOLOS = new Map(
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

const DELIMITADORES = new Map([
  ['matrix', null],
  ['smallmatrix', null],
  ['pmatrix', '('],
  ['bmatrix', '['],
  ['Bmatrix', '{'],
  ['vmatrix', '|'],
  ['Vmatrix', '‖'],
]);

export function latexToTypst(latex: string): FormulaTypst {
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
    const elementos = new LatexParser(expression).leerSecuencia();
    return { tipo: 'matematica', elementos };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { tipo: 'literal', valor: source };
  }
}

class LatexParser {
  private position = 0;

  constructor(private readonly source: string) {}

  leerSecuencia(fin: readonly string[] = [], profundidad = 0): Formula[] {
    if (profundidad > 32) throw new SyntaxError();
    const elementos: Formula[] = [];

    while (this.position < this.source.length) {
      const siguiente = this.source[this.position]!;
      if (
        fin.some(
          (token) =>
            this.source.startsWith(token, this.position) &&
            (!/[A-Za-z]$/u.test(token) ||
              !/[A-Za-z]/u.test(
                this.source[this.position + token.length] ?? '',
              )),
        )
      )
        break;
      if (/\s/u.test(siguiente)) {
        this.position++;
      } else if (siguiente === '^' || siguiente === '_') {
        this.position++;
        const ultimo = elementos.pop();
        if (!ultimo) throw new SyntaxError();
        const scripts: Extract<Formula, { tipo: 'scripts' }> =
          ultimo.tipo === 'scripts'
            ? ultimo
            : { tipo: 'scripts', base: ultimo };
        const nombre = siguiente === '^' ? 'sup' : 'sub';
        if (scripts[nombre]) throw new SyntaxError();
        scripts[nombre] = this.leerArgumento(profundidad + 1);
        elementos.push(scripts);
      } else {
        const elemento = this.leerAtomo(profundidad + 1);
        if (elemento) elementos.push(elemento);
      }
    }
    return elementos;
  }

  private consumir(token: string): boolean {
    if (!this.source.startsWith(token, this.position)) return false;
    this.position += token.length;
    return true;
  }

  private omitirEspacios(): void {
    while (/\s/u.test(this.source[this.position] ?? '')) this.position++;
  }

  private leerArgumento(profundidad: number): Formula[] {
    this.omitirEspacios();
    if (this.consumir('{')) {
      const valor = this.leerSecuencia(['}'], profundidad);
      if (!this.consumir('}')) throw new SyntaxError();
      return valor;
    }
    const atomo = this.leerAtomo(profundidad);
    if (!atomo) throw new SyntaxError();
    return [atomo];
  }

  private leerAtomo(profundidad: number): Formula | null {
    if (profundidad > 32) throw new SyntaxError();
    if (this.source.startsWith('{', this.position)) {
      return { tipo: 'grupo', valor: this.leerArgumento(profundidad) };
    }
    if (this.consumir('\\')) {
      return this.leerComando(this.leerNombreComando(), profundidad);
    }

    const caracter = this.source[this.position++];
    if (
      !caracter ||
      !/^[\p{L}\p{N}\p{M}\p{Sm}.,:;()[\]!?|'-]$/u.test(caracter)
    ) {
      throw new SyntaxError();
    }
    return { tipo: 'simbolo', valor: caracter === '-' ? '−' : caracter };
  }

  private leerNombreComando(): string {
    const comando = /^[A-Za-z]+|^[^\n]/u.exec(
      this.source.slice(this.position),
    )?.[0];
    if (!comando) throw new SyntaxError();
    this.position += comando.length;
    return comando;
  }

  private leerComando(comando: string, profundidad: number): Formula | null {
    const simbolo = SIMBOLOS.get(comando);
    if (simbolo) return { tipo: 'simbolo', valor: simbolo };

    switch (comando) {
      case 'frac':
      case 'dfrac':
      case 'tfrac':
        return {
          tipo: 'fraccion',
          numerador: this.leerArgumento(profundidad + 1),
          denominador: this.leerArgumento(profundidad + 1),
        };
      case 'sqrt':
        return { tipo: 'raiz', valor: this.leerArgumento(profundidad + 1) };
      case 'text':
      case 'mathrm':
      case 'operatorname':
        return { tipo: 'texto', valor: this.leerGrupoLiteral() };
      case 'left': {
        const inicio = this.leerDelimitador();
        const valor = this.leerSecuencia(['\\right'], profundidad);
        if (!this.consumir('\\right')) throw new SyntaxError();
        const fin = this.leerDelimitador();
        return { tipo: 'delimitado', valor: [...inicio, ...valor, ...fin] };
      }
      case 'begin':
        return this.leerMatriz(profundidad + 1);
      case ',':
      case ';':
      case ' ':
      case 'quad':
      case 'qquad':
        return { tipo: 'texto', valor: ' ' };
      case '!':
        return null;
      default:
        throw new SyntaxError();
    }
  }

  private leerDelimitador(): Formula[] {
    this.omitirEspacios();
    if (this.consumir('.')) return [];
    const valor = this.consumir('\\')
      ? SIMBOLOS.get(this.leerNombreComando())
      : this.source[this.position++];
    if (!valor || !'()[]{}|‖⟨⟩'.includes(valor)) throw new SyntaxError();
    return [{ tipo: 'simbolo', valor }];
  }

  private leerGrupoLiteral(): string {
    this.omitirEspacios();
    const grupo = /^\{([^{}]*)\}/u.exec(this.source.slice(this.position));
    if (!grupo) throw new SyntaxError();
    this.position += grupo[0].length;
    return grupo[1]!;
  }

  private leerMatriz(profundidad: number): Formula {
    const entorno = this.leerGrupoLiteral();
    const delimitador = DELIMITADORES.get(entorno);
    if (delimitador === undefined) throw new SyntaxError();

    const fin = ['&', '\\\\', '\\end'];
    const filas: Formula[][][] = [];
    let fila: Formula[][] = [];
    while (true) {
      fila.push(this.leerSecuencia(fin, profundidad));
      if (fila.length > 32 || filas.length >= 32) throw new SyntaxError();
      if (this.consumir('&')) continue;
      filas.push(fila);
      if (fila.length !== filas[0]!.length) throw new SyntaxError();
      if (this.consumir('\\end')) {
        if (this.leerGrupoLiteral() !== entorno) throw new SyntaxError();
        return { tipo: 'matriz', delimitador, filas };
      }
      if (!this.consumir('\\\\')) throw new SyntaxError();
      fila = [];
    }
  }
}
