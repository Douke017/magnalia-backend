import { ReferenciaResultadoInvalidoError } from './ports/referencia-solver.port.js';
import {
  sanitizeIncidenciaMensaje,
  validateEjerciciosReferencia,
} from './referencia-validator.js';

describe('validateEjerciciosReferencia', () => {
  it('normaliza y ordena pasos validos por numero', () => {
    const result = validateEjerciciosReferencia([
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

  it('rechaza arreglos vacios, pasos vacios, numeros duplicados o limites excedidos', () => {
    expect(() => validateEjerciciosReferencia([])).toThrow(
      ReferenciaResultadoInvalidoError,
    );
    expect(() =>
      validateEjerciciosReferencia([{ ejercicio: '1', pasos: [] }]),
    ).toThrow(ReferenciaResultadoInvalidoError);
    expect(() =>
      validateEjerciciosReferencia([
        {
          ejercicio: '1',
          pasos: [
            { numero: 1, latex: 'a=1' },
            { numero: 1, latex: 'b=2' },
          ],
        },
      ]),
    ).toThrow(ReferenciaResultadoInvalidoError);
    expect(() =>
      validateEjerciciosReferencia([
        {
          ejercicio: '1',
          pasos: [{ numero: 0, latex: 'a=1' }],
        },
      ]),
    ).toThrow(ReferenciaResultadoInvalidoError);
    expect(() =>
      validateEjerciciosReferencia([
        {
          ejercicio: 'a'.repeat(81),
          pasos: [{ numero: 1, latex: 'a=1' }],
        },
      ]),
    ).toThrow(ReferenciaResultadoInvalidoError);
    expect(() =>
      validateEjerciciosReferencia([
        {
          ejercicio: '1',
          pasos: [{ numero: 1, latex: 'x'.repeat(9001) }],
        },
      ]),
    ).toThrow(ReferenciaResultadoInvalidoError);
  });

  it('recorta mensajes de incidencia a 240 caracteres Unicode', () => {
    const longMsg = '∑'.repeat(260);
    expect(Array.from(sanitizeIncidenciaMensaje(longMsg, 'fallback'))).toHaveLength(
      240,
    );
    expect(sanitizeIncidenciaMensaje('   ', 'fallback')).toBe('fallback');
  });
});
