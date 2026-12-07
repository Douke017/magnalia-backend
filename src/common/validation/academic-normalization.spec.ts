import {
  cleanDisplayText,
  normalizeComparisonKey,
  normalizeEmail,
  normalizeMateriaCodigo,
} from './academic-normalization.js';

describe('academic-normalization (reglas canonicas D-02)', () => {
  it('normaliza codigo de materia con trim, colapso de espacios y mayusculas', () => {
    expect(normalizeMateriaCodigo('  mat-101  ')).toBe('MAT-101');
    expect(normalizeMateriaCodigo('mat   101')).toBe('MAT 101');
  });

  it('limpia texto visible conservando tildes en NFC y genera clave de comparacion en minusculas es', () => {
    const nfd = 'Ca\u0301lculo   I '.normalize('NFD');
    expect(cleanDisplayText(nfd)).toBe('Cálculo I');
    expect(normalizeComparisonKey(nfd)).toBe('cálculo i');
    expect(normalizeComparisonKey('  PARALELO   A ')).toBe('paralelo a');
    expect(normalizeComparisonKey('Cálculo I')).not.toBe(
      normalizeComparisonKey('Calculo I'),
    );
  });

  it('normaliza correos electronicos con trim y minusculas', () => {
    expect(normalizeEmail('  Ana.Perez@UCB.EDU.BO  ')).toBe(
      'ana.perez@ucb.edu.bo',
    );
  });
});
