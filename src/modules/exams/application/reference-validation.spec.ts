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
});
