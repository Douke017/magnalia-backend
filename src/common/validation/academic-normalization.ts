/**
 * Canonical academic normalization and validation utilities (D-02).
 * Preserve accented display text in NFC and generate deterministic keys
 * for comparison and PostgreSQL unique indexes.
 */

export const SUBJECT_CODE_REGEX = /^[A-Z]{3}-\d{3}$/;
export const SECTION_DESIGNATION_REGEX = /^Paralelo [1-7]$/;
const SECTION_DESIGNATION_INPUT_REGEX = /^paralelo ([1-7])$/i;
const SUBJECT_NAME_CHARS_REGEX = /^\p{L}+(?: \p{L}+)*$/u;
const STRICT_ROMAN_NUMERAL_REGEX =
  /^(?=[MDCLXVI])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i;
const ALLOWED_ROMAN_LEVELS = new Set(['I', 'II', 'III', 'IV', 'V']);

export function cleanDisplayText(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

export function normalizeSubjectCode(value: string): string {
  return cleanDisplayText(value).toUpperCase();
}

export function normalizeComparisonKey(value: string): string {
  return cleanDisplayText(value).toLocaleLowerCase('es');
}

export function normalizeEmail(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

export function isValidSubjectCode(codeNorm: string): boolean {
  return SUBJECT_CODE_REGEX.test(codeNorm);
}

/**
 * Allow only Unicode letters and spaces, optionally followed by a level
 * in Roman numerals I–V. Reject Arabic digits, symbols, and numerals above V.
 */
export function isValidSubjectName(cleanName: string): boolean {
  if (!SUBJECT_NAME_CHARS_REGEX.test(cleanName)) {
    return false;
  }
  const tokens = cleanName.split(' ');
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
 * Normalize section designations to the closed range "Paralelo 1" through "Paralelo 7".
 * Return null for any value outside the permitted range.
 */
export function canonicalizeSectionDesignation(raw: string): string | null {
  const cleaned = cleanDisplayText(raw);
  const match = SECTION_DESIGNATION_INPUT_REGEX.exec(cleaned);
  if (!match) {
    return null;
  }
  return `Paralelo ${match[1]}`;
}
