/**
 * Utilidades canonicas de normalizacion para el dominio academico (D-02).
 * Preservan escritura limpia con tildes (NFC) y generan claves deterministas
 * para comparacion e indices de unicidad en SQLite.
 */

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
