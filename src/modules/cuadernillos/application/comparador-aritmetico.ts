import type {
  ComparadorCuadernillo,
  EntradaComparacion,
  ResultadoComparacion,
} from './ports/cuadernillo-pipeline.port.js';
import type { ObservacionFase1 } from './types/cuadernillos.types.js';

type Racional = readonly [numerador: bigint, denominador: bigint];

function normalizar(latex: string): string {
  return latex
    .replace(/\\(?:left|right|quad|qquad)\b|\\[,!; ]|[$\s]/gu, '')
    .replace(/\\(?:cdot|times)\b|[×⋅]/gu, '*')
    .replace(/\\div\b/gu, '/')
    .replaceAll('−', '-');
}

function aritmetica(latex: string): Racional | undefined {
  if (latex.length > 128) return undefined;
  let expresion = latex;
  for (;;) {
    const siguiente = expresion.replace(
      /\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}/gu,
      '(($1)/($2))',
    );
    if (siguiente === expresion) break;
    expresion = siguiente;
    if (expresion.length > 256) return undefined;
  }

  const tokens = expresion.match(/\d{1,12}(?:\.\d{1,12})?|[()+*/-]/gu) ?? [];
  if (tokens.join('') !== expresion || tokens.length > 64) return undefined;
  try {
    return new CalculoExacto(tokens).resolver();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

class CalculoExacto {
  private index = 0;

  constructor(private readonly tokens: readonly string[]) {}

  resolver(): Racional {
    const resultado = this.suma();
    if (this.index !== this.tokens.length) throw new SyntaxError();
    return resultado;
  }

  private suma(): Racional {
    let [a, b] = this.producto();
    while (this.tokens[this.index] === '+' || this.tokens[this.index] === '-') {
      const signo = this.tokens[this.index++] === '+' ? 1n : -1n;
      const [c, d] = this.producto();
      [a, b] = [a * d + signo * b * c, b * d];
    }
    return [a, b];
  }

  private producto(): Racional {
    let [a, b] = this.atomo();
    while (this.tokens[this.index] === '*' || this.tokens[this.index] === '/') {
      const multiplica = this.tokens[this.index++] === '*';
      const [c, d] = this.atomo();
      if (!multiplica && c === 0n) throw new SyntaxError();
      [a, b] = multiplica ? [a * c, b * d] : [a * d, b * c];
    }
    return [a, b];
  }

  private atomo(): Racional {
    const token = this.tokens[this.index++];
    if (token === '(') {
      const valor = this.suma();
      if (this.tokens[this.index++] !== ')') throw new SyntaxError();
      return valor;
    }
    if (token === '-' || token === '+') {
      const [a, b] = this.atomo();
      return [token === '-' ? -a : a, b];
    }
    if (!token || !/^\d/u.test(token)) throw new SyntaxError();
    const [entero, decimales = ''] = token.split('.');
    return [BigInt(entero + decimales), 10n ** BigInt(decimales.length)];
  }
}

function iguales(a: Racional, b: Racional): boolean {
  return a[0] * b[1] === b[0] * a[1];
}

// Solo permuta sumandos simples. La precedencia del resto del LaTeX queda
// fuera de esta prueba y se presenta para revisión cuando corresponde.
function sumaSimple(latex: string): string | undefined {
  return /^(?:\d+|[a-zA-Z])(?:\+(?:\d+|[a-zA-Z]))+$/u.test(latex)
    ? latex.split('+').sort().join('+')
    : undefined;
}

function expresionesEquivalentes(a: string, b: string): boolean {
  if (a === b) return true;
  const numeroA = aritmetica(a);
  const numeroB = aritmetica(b);
  if (numeroA && numeroB) return iguales(numeroA, numeroB);
  const sumaA = sumaSimple(a);
  return sumaA !== undefined && sumaA === sumaSimple(b);
}

function equivalentes(a: string, b: string): boolean {
  const ladosA = a.split('=');
  const ladosB = b.split('=');
  return (
    ladosA.length === ladosB.length &&
    (ladosA.every((lado, index) =>
      expresionesEquivalentes(lado, ladosB[index]!),
    ) ||
      (ladosA.length === 2 &&
        expresionesEquivalentes(ladosA[0]!, ladosB[1]!) &&
        expresionesEquivalentes(ladosA[1]!, ladosB[0]!)))
  );
}

function leerIgualdadNumerica(latex: string): [Racional, Racional] | undefined {
  const lados = latex.split('=');
  if (lados.length !== 2) return undefined;
  const a = aritmetica(lados[0]!);
  const b = aritmetica(lados[1]!);
  return a && b ? [a, b] : undefined;
}

export function claveEjercicio(ejercicio: string): string {
  const etiqueta = ejercicio
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/^(?:ejercicio|problema|inciso)\s+/u, '');
  return (
    /^(\d+[a-z]?(?:\.\d+[a-z]?)*)(?:$|\s*[.:)–—-]\s*|\s+)/u.exec(etiqueta)?.[1] ?? etiqueta
  );
}

export class ComparadorAritmetico implements ComparadorCuadernillo {
  async comparar({
    referencia,
    transcripcion,
  }: EntradaComparacion): Promise<ResultadoComparacion> {
    const soluciones = new Map<string, string[] | null>();
    for (const ejercicio of referencia) {
      const clave = claveEjercicio(ejercicio.ejercicio);
      soluciones.set(
        clave,
        soluciones.has(clave)
          ? null
          : ejercicio.pasos.map(({ latex }) => normalizar(latex)),
      );
    }

    const observaciones: ObservacionFase1[] = [];
    for (const { ejercicio, pagina, paso, latex, lectura } of transcripcion) {
      if (lectura === 'DUDOSA' || latex === null) continue;
      const expresion = normalizar(latex).replace(/^\d+\)/u, '');
      const igualdad = leerIgualdadNumerica(expresion);
      const ref = soluciones.get(claveEjercicio(ejercicio));

      if (igualdad && !iguales(...igualdad)) {
        observaciones.push({
          ejercicio,
          pagina,
          paso,
          categoria: 'ERROR_SUSTENTADO',
          detalle:
            'La igualdad escrita es incorrecta: sus dos miembros numéricos se evalúan a valores distintos.',
        });
      } else if (
        !ref?.some((pasoReferencia) => equivalentes(expresion, pasoReferencia))
      ) {
        observaciones.push({
          ejercicio,
          pagina,
          paso,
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
      modelo: 'aritmetica-exacta-v2',
      observaciones,
      puntajeEstimado: null,
    };
  }
}
