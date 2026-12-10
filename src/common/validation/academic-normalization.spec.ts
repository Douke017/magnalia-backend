import {
  canonicalizeSectionDesignation,
  cleanDisplayText,
  isValidSubjectCode,
  isValidSubjectName,
  normalizeComparisonKey,
  normalizeEmail,
  normalizeSubjectCode,
} from './academic-normalization.js';

describe('Canonical academic normalization and UCB formats under D-02', () => {
  it('trims, collapses whitespace, and uppercases subject codes and validates the SIGLA-NNN format', () => {
    expect(normalizeSubjectCode('  mat-101  ')).toBe('MAT-101');
    expect(normalizeSubjectCode('mat   101')).toBe('MAT 101');
    expect(isValidSubjectCode('MAT-101')).toBe(true);
    expect(isValidSubjectCode('FIS-202')).toBe(true);
    expect(isValidSubjectCode('MAT101')).toBe(false);
    expect(isValidSubjectCode('MA-101')).toBe(false);
    expect(isValidSubjectCode('MAT-12')).toBe(false);
    expect(isValidSubjectCode('MAT-1010')).toBe(false);
  });

  it('preserves accents in NFC display text and validates Roman levels I–V without Arabic digits', () => {
    const nfd = 'Ca\u0301lculo   I '.normalize('NFD');
    expect(cleanDisplayText(nfd)).toBe('Cálculo I');
    expect(normalizeComparisonKey(nfd)).toBe('cálculo i');
    expect(normalizeComparisonKey('  PARALELO   1 ')).toBe('paralelo 1');
    expect(normalizeComparisonKey('Cálculo I')).not.toBe(
      normalizeComparisonKey('Calculo I'),
    );

    expect(isValidSubjectName('Cálculo II')).toBe(true);
    expect(isValidSubjectName('Álgebra Lineal')).toBe(true);
    expect(isValidSubjectName('Física V')).toBe(true);
    expect(isValidSubjectName('Ingeniería Civil')).toBe(true);
    expect(isValidSubjectName('Ingeniería CIVIL')).toBe(true);
    expect(isValidSubjectName('Cálculo 2')).toBe(false);
    expect(isValidSubjectName('Cálculo VI')).toBe(false);
    expect(isValidSubjectName('Cálculo vi')).toBe(false);
    expect(isValidSubjectName('Cálculo Vi')).toBe(false);
    expect(isValidSubjectName('Física #1')).toBe(false);
  });

  it('canonicalizes section designations in the closed range Paralelo 1 to Paralelo 7', () => {
    expect(canonicalizeSectionDesignation('Paralelo 1')).toBe('Paralelo 1');
    expect(canonicalizeSectionDesignation('  paralelo   7 ')).toBe('Paralelo 7');
    expect(canonicalizeSectionDesignation('Paralelo A')).toBeNull();
    expect(canonicalizeSectionDesignation('Paralelo 0')).toBeNull();
    expect(canonicalizeSectionDesignation('Paralelo 8')).toBeNull();
    expect(canonicalizeSectionDesignation('1')).toBeNull();
  });

  it('trims and lowercases email addresses', () => {
    expect(normalizeEmail('  Ana.Perez@UCB.EDU.BO  ')).toBe(
      'ana.perez@ucb.edu.bo',
    );
  });
});
