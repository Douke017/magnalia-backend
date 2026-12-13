import { InvalidReferenceResultError } from './ports/reference-solver.port.js';
import {
  sanitizeIssueMessage,
  validateReferenceExercises,
} from './reference-validation.js';

describe('Reference exercise validation', () => {
  it('normalizes and sorts valid steps by number', () => {
    const result = validateReferenceExercises([
      {
        ejercicio: '  Ejercicio 1  ',
        pasos: [
          { numero: 2, latex: '  x = 4  ' },
          { numero: 1, latex: '2x = 8' },
        ],
      },
    ]);

    expect(result).toEqual([
      {
        ejercicio: 'Ejercicio 1',
        pasos: [
          { numero: 1, latex: '2x = 8' },
          { numero: 2, latex: 'x = 4' },
        ],
      },
    ]);
  });

  it('rejects empty arrays, empty steps, duplicate numbers, and exceeded limits', () => {
    expect(() => validateReferenceExercises([])).toThrow(
      InvalidReferenceResultError,
    );
    expect(() =>
      validateReferenceExercises([{ ejercicio: '1', pasos: [] }]),
    ).toThrow(InvalidReferenceResultError);
    expect(() =>
      validateReferenceExercises([
        {
          ejercicio: '1',
          pasos: [
            { numero: 1, latex: 'a=1' },
            { numero: 1, latex: 'b=2' },
          ],
        },
      ]),
    ).toThrow(InvalidReferenceResultError);
    expect(() =>
      validateReferenceExercises([
        {
          ejercicio: '1',
          pasos: [{ numero: 0, latex: 'a=1' }],
        },
      ]),
    ).toThrow(InvalidReferenceResultError);
    expect(() =>
      validateReferenceExercises([
        {
          ejercicio: 'a'.repeat(81),
          pasos: [{ numero: 1, latex: 'a=1' }],
        },
      ]),
    ).toThrow(InvalidReferenceResultError);
    expect(() =>
      validateReferenceExercises([
        {
          ejercicio: '1',
          pasos: [{ numero: 1, latex: 'x'.repeat(9001) }],
        },
      ]),
    ).toThrow(InvalidReferenceResultError);
  });

  it('truncates issue messages to 240 Unicode characters', () => {
    const longMsg = '∑'.repeat(260);
    expect(Array.from(sanitizeIssueMessage(longMsg, 'fallback'))).toHaveLength(
      240,
    );
    expect(sanitizeIssueMessage('   ', 'fallback')).toBe('fallback');
  });

  it('preserves valid proposed criteria, drops malformed ones safely, and strips criteria on parent groups', () => {
    const result = validateReferenceExercises([
      {
        ejercicio: 'Ejercicio 3',
        pasos: [{ numero: 1, latex: '\\text{Calcular los límites}' }],
        criterioResultado: {
          objetivo: { tipo: 'VALOR' },
          resultadoEsperado: '1',
          puntajeMaximo: 2,
        },
      },
      {
        ejercicio: '3a',
        pasos: [{ numero: 1, latex: '1' }],
        criterioResultado: {
          objetivo: { tipo: 'VALOR', nombre: 'ignored' },
          resultadoEsperado: '1',
          puntajeMaximo: 1.9,
        },
      },
      {
        ejercicio: '3c',
        pasos: [{ numero: 1, latex: 'e^{2/3}' }],
        criterioResultado: {
          objetivo: { tipo: 'EXPONENCIAL' },
          resultadoEsperado: 'exp(2/3)',
          puntajeMaximo: 1.9,
        },
      },
      {
        ejercicio: '5',
        pasos: [{ numero: 1, latex: 'a=-5, b=-16' }],
        criterioResultado: {
          objetivo: { tipo: 'ASIGNACIONES', nombres: ['b', 'a'] },
          resultadoEsperado: 'a=-5; b=-16',
          puntajeMaximo: 4.2,
        },
      },
      {
        ejercicio: '6',
        pasos: [{ numero: 1, latex: 'x=1' }],
        criterioResultado: {
          objetivo: { tipo: 'VALOR' },
          resultadoEsperado: 'no-es-un-numero',
          puntajeMaximo: 3,
        },
      },
    ]);

    expect(result[0]?.criterioResultado).toBeUndefined();
    expect(result[1]?.criterioResultado).toEqual({
      objetivo: { tipo: 'VALOR' },
      resultadoEsperado: '1',
      puntajeMaximo: 1.9,
    });
    expect(result[2]?.criterioResultado).toEqual({
      objetivo: { tipo: 'EXPONENCIAL' },
      resultadoEsperado: 'exp(2/3)',
      puntajeMaximo: 1.9,
    });
    expect(result[3]?.criterioResultado).toEqual({
      objetivo: { tipo: 'ASIGNACIONES', nombres: ['a', 'b'] },
      resultadoEsperado: 'a=-5; b=-16',
      puntajeMaximo: 4.2,
    });
    expect(result[4]?.criterioResultado).toBeUndefined();
  });
});
