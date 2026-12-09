/**
 * Utilidades canonicas de normalizacion y validacion para el dominio academico (D-02).
 * Preservan escritura limpia con tildes (NFC) y generan claves deterministas
 * para comparacion e indices de unicidad en SQLite.
 */

export const MATERIA_CODIGO_REGEX = /^[A-Z]{3}-\d{3}$/;
export const PARALELO_DESIGNACION_REGEX = /^Paralelo [1-7]$/;
const PARALELO_DESIGNACION_INPUT_REGEX = /^paralelo ([1-7])$/i;
const MATERIA_NOMBRE_CHARS_REGEX = /^\p{L}+(?: \p{L}+)*$/u;
const STRICT_ROMAN_NUMERAL_REGEX =
  /^(?=[MDCLXVI])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i;
const ALLOWED_ROMAN_LEVELS = new Set(['I', 'II', 'III', 'IV', 'V']);

export function cleanDisplayText(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

export function normalizeMateriaCodigo(value: string): string {
  return cleanDisplayText(value).toUpperCase();
}

export function normalizeComparisonKey(value: string): string {
  return cleanDisplayText(value).toLocaleLowerCase('es');
}

export function normalizeEmail(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

export function isValidMateriaCodigo(codigoNorm: string): boolean {
  return MATERIA_CODIGO_REGEX.test(codigoNorm);
}

/**
 * Permite solo letras Unicode y espacios, opcionalmente seguido de un nivel
 * en numeros romanos I-V. Rechaza digitos arabigos, simbolos y romanos > V.
 */
export function isValidMateriaNombre(nombreLimpio: string): boolean {
  if (!MATERIA_NOMBRE_CHARS_REGEX.test(nombreLimpio)) {
    return false;
  }
  const tokens = nombreLimpio.split(' ');
  const lastToken = tokens[tokens.length - 1]!;
  if (
    tokens.length > 1 &&
    STRICT_ROMAN_NUMERAL_REGEX.test(lastToken) &&
    !ALLOWED_ROMAN_LEVELS.has(lastToken.toUpperCase())
  ) {
    return false;
  }
  return true;
}

/**
 * Normaliza la designacion al rango cerrado "Paralelo 1" .. "Paralelo 7".
 * Devuelve null si el valor no pertenece al rango permitido.
 */
export function canonicalizeParaleloDesignacion(raw: string): string | null {
  const cleaned = cleanDisplayText(raw);
  const match = PARALELO_DESIGNACION_INPUT_REGEX.exec(cleaned);
  if (!match) {
    return null;
  }
  return `Paralelo ${match[1]}`;
}
