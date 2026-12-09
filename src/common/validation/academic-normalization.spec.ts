import {
  canonicalizeParaleloDesignacion,
  cleanDisplayText,
  isValidMateriaCodigo,
  isValidMateriaNombre,
  normalizeComparisonKey,
  normalizeEmail,
  normalizeMateriaCodigo,
} from './academic-normalization.js';

describe('academic-normalization (reglas canonicas D-02 y formatos UCB)', () => {
  it('normaliza codigo de materia con trim, colapso de espacios y mayusculas y valida SIGLA-NNN', () => {
    expect(normalizeMateriaCodigo('  mat-101  ')).toBe('MAT-101');
    expect(normalizeMateriaCodigo('mat   101')).toBe('MAT 101');
    expect(isValidMateriaCodigo('MAT-101')).toBe(true);
    expect(isValidMateriaCodigo('FIS-202')).toBe(true);
    expect(isValidMateriaCodigo('MAT101')).toBe(false);
    expect(isValidMateriaCodigo('MA-101')).toBe(false);
    expect(isValidMateriaCodigo('MAT-12')).toBe(false);
    expect(isValidMateriaCodigo('MAT-1010')).toBe(false);
  });

  it('limpia texto visible conservando tildes en NFC y valida nombres con romanos I-V sin digitos arabigos', () => {
    const nfd = 'Ca\u0301lculo   I '.normalize('NFD');
    expect(cleanDisplayText(nfd)).toBe('Cálculo I');
    expect(normalizeComparisonKey(nfd)).toBe('cálculo i');
    expect(normalizeComparisonKey('  PARALELO   1 ')).toBe('paralelo 1');
    expect(normalizeComparisonKey('Cálculo I')).not.toBe(
      normalizeComparisonKey('Calculo I'),
    );

    expect(isValidMateriaNombre('Cálculo II')).toBe(true);
    expect(isValidMateriaNombre('Álgebra Lineal')).toBe(true);
    expect(isValidMateriaNombre('Física V')).toBe(true);
    expect(isValidMateriaNombre('Ingeniería Civil')).toBe(true);
    expect(isValidMateriaNombre('Ingeniería CIVIL')).toBe(true);
    expect(isValidMateriaNombre('Cálculo 2')).toBe(false);
    expect(isValidMateriaNombre('Cálculo VI')).toBe(false);
    expect(isValidMateriaNombre('Cálculo vi')).toBe(false);
    expect(isValidMateriaNombre('Cálculo Vi')).toBe(false);
    expect(isValidMateriaNombre('Física #1')).toBe(false);
  });

  it('valida y canoniza designacion de paralelo en rango cerrado Paralelo 1 a Paralelo 7', () => {
    expect(canonicalizeParaleloDesignacion('Paralelo 1')).toBe('Paralelo 1');
    expect(canonicalizeParaleloDesignacion('  paralelo   7 ')).toBe('Paralelo 7');
    expect(canonicalizeParaleloDesignacion('Paralelo A')).toBeNull();
    expect(canonicalizeParaleloDesignacion('Paralelo 0')).toBeNull();
    expect(canonicalizeParaleloDesignacion('Paralelo 8')).toBeNull();
    expect(canonicalizeParaleloDesignacion('1')).toBeNull();
  });

  it('normaliza correos electronicos con trim y minusculas', () => {
    expect(normalizeEmail('  Ana.Perez@UCB.EDU.BO  ')).toBe(
      'ana.perez@ucb.edu.bo',
    );
  });
});
