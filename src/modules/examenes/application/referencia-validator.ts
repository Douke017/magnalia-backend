import { ReferenciaResultadoInvalidoError } from './ports/referencia-solver.port.js';
import type {
  EjercicioReferencia,
  PasoReferencia,
} from './types/examenes.types.js';

const MAX_EJERCICIO_LENGTH = 80;
const MAX_LATEX_LENGTH = 9000;
const MAX_MENSAJE_INCIDENCIA_LENGTH = 240;

function unicodeLength(value: string): number {
  return Array.from(value).length;
}

export function sanitizeIncidenciaMensaje(
  raw: string | undefined,
  fallback: string,
): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const source = trimmed.length > 0 ? trimmed : fallback;
  const chars = Array.from(source);
  if (chars.length <= MAX_MENSAJE_INCIDENCIA_LENGTH) {
    return source;
  }
  return chars.slice(0, MAX_MENSAJE_INCIDENCIA_LENGTH).join('');
}

export function validateEjerciciosReferencia(
  raw: unknown,
): EjercicioReferencia[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ReferenciaResultadoInvalidoError(
      'La referencia debe contener al menos un ejercicio resuelto.',
    );
  }

  const normalized: EjercicioReferencia[] = [];

  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new ReferenciaResultadoInvalidoError(
        'Cada ejercicio de la referencia debe ser un objeto valido.',
      );
    }

    const record = item as Record<string, unknown>;
    if (typeof record['ejercicio'] !== 'string') {
      throw new ReferenciaResultadoInvalidoError(
        'Cada ejercicio debe incluir un identificador textual.',
      );
    }
    const ejercicio = record['ejercicio'].trim();
    const ejercicioLen = unicodeLength(ejercicio);
    if (ejercicioLen < 1 || ejercicioLen > MAX_EJERCICIO_LENGTH) {
      throw new ReferenciaResultadoInvalidoError(
        'El identificador del ejercicio excede los limites permitidos.',
      );
    }

    const rawPasos = record['pasos'];
    if (!Array.isArray(rawPasos) || rawPasos.length === 0) {
      throw new ReferenciaResultadoInvalidoError(
        'Cada ejercicio debe incluir al menos un paso en LaTeX.',
      );
    }

    const seenNumeros = new Set<number>();
    const pasos: PasoReferencia[] = [];

    for (const rawPaso of rawPasos) {
      if (
        typeof rawPaso !== 'object' ||
        rawPaso === null ||
        Array.isArray(rawPaso)
      ) {
        throw new ReferenciaResultadoInvalidoError(
          'Cada paso de la referencia debe ser un objeto valido.',
        );
      }

      const pasoRecord = rawPaso as Record<string, unknown>;
      const numero = pasoRecord['numero'];
      if (
        typeof numero !== 'number' ||
        !Number.isInteger(numero) ||
        numero < 1 ||
        seenNumeros.has(numero)
      ) {
        throw new ReferenciaResultadoInvalidoError(
          'Cada paso debe tener un numero entero positivo unico.',
        );
      }
      seenNumeros.add(numero);

      if (typeof pasoRecord['latex'] !== 'string') {
        throw new ReferenciaResultadoInvalidoError(
          'Cada paso debe incluir contenido LaTeX textual.',
        );
      }
      const latex = pasoRecord['latex'].trim();
      const latexLen = unicodeLength(latex);
      if (latexLen < 1 || latexLen > MAX_LATEX_LENGTH) {
        throw new ReferenciaResultadoInvalidoError(
          'El contenido LaTeX de un paso esta vacio o supera el maximo permitido.',
        );
      }

      pasos.push({ numero, latex });
    }

    pasos.sort((a, b) => a.numero - b.numero);
    normalized.push({ ejercicio, pasos });
  }

  return normalized;
}
