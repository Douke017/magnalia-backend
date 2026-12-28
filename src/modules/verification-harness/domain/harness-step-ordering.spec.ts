import { describe, expect, it } from 'vitest';
import {
  mergeObservationsIntoHarnessSteps,
  orderStepsForHarness,
  prepareComparisonSteps,
  stepStateToObservationCategory,
} from './harness-step-ordering.js';

describe('Harness pre-validation step ordering and cross-page continuity', () => {
  it('shares only the ordered academic fields with the worker and the A/B comparison', () => {
    const step = {
      ejercicio: 'b', lectura: 'LEGIBLE' as const, latex: ' x ', paso: 9,
      pasoId: 'internal', ejercicioId: 'internal', corregido: true,
    };
    const input = [
      { ...step, pagina: 2, marcaCierre: 'RESPUESTA' as const },
      { ...step, pagina: 1 },
    ];
    const reference = [{ ejercicioId: 'internal', claveEjercicio: '3b', clavePadre: '3' }];
    const expected = [
      { ejercicio: 'b', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x' },
      { ejercicio: 'b', pagina: 2, paso: 2, lectura: 'LEGIBLE', latex: 'x', marcaCierre: 'RESPUESTA' },
    ];
    expect(prepareComparisonSteps(input, reference)).toStrictEqual(expected);
    expect(prepareComparisonSteps(input, reference)).toStrictEqual(expected);
    expect(input[0]).toMatchObject({ pagina: 2, paso: 9, latex: ' x ' });
  });

  it.each([
    ['b', ['3a', '3b', '3c'], '3b'],
    ['Inciso C', ['3b', '3c'], '3c'],
    ['b.', ['3b'], '3b'],
    ['b)', ['3b'], '3b'],
    ['b', ['b', '3b'], 'b'],
    ['b', ['3b', '4b'], null],
    ['b?', ['3b'], null],
    ['b/c', ['3b', '3c'], null],
    ['9', ['3a'], null],
  ] as const)('resolves %s against %j without relabeling the step', (label, keys, expected) => {
    const [step] = orderStepsForHarness(
      [{ pageNumber: 2, steps: [{ ejercicio: label, latex: '1', lectura: 'LEGIBLE' }] }],
      keys.map((key) => ({ ejercicioId: key, claveEjercicio: key, clavePadre: null })),
    );
    expect(step).toMatchObject({ ejercicio: label, resolvedExerciseId: expected });
  });

  it('sorts pages deterministically, cleans LaTeX whitespace, and carries exercise continuity across pages', () => {
    const ordered = orderStepsForHarness(
      [
        {
          pageNumber: 2,
          steps: [
            {
              ejercicio: 'Sin identificar',
              latex: '  x = 2  \r\n',
              lectura: 'LEGIBLE',
              marcaCierre: 'RESPUESTA',
            },
            {
              ejercicio: '2a',
              latex: null,
              lectura: 'DUDOSA',
            },
          ],
        },
        {
          pageNumber: 1,
          steps: [
            {
              ejercicio: '1',
              latex: '2x = 4',
              lectura: 'LEGIBLE',
              marcaCierre: 'LIMITE_VISIBLE',
            },
          ],
        },
      ],
      [
        {
          ejercicioId: '11111111-1111-4111-8111-111111111111',
          claveEjercicio: '1',
          clavePadre: null,
        },
        {
          ejercicioId: '22222222-2222-4222-8222-222222222222',
          claveEjercicio: '2a',
          clavePadre: '2',
        },
      ],
    );

    expect(ordered).toEqual([
      {
        ejercicio: '1',
        pagina: 1,
        paso: 1,
        pageOrder: 1,
        latex: '2x = 4',
        lectura: 'LEGIBLE',
        marcaCierre: 'LIMITE_VISIBLE',
        resolvedExerciseId: '11111111-1111-4111-8111-111111111111',
        storedClosingMark: 'FINAL',
      },
      {
        ejercicio: 'Sin identificar',
        pagina: 2,
        paso: 1,
        pageOrder: 1,
        latex: 'x = 2',
        lectura: 'LEGIBLE',
        marcaCierre: 'RESPUESTA',
        resolvedExerciseId: '11111111-1111-4111-8111-111111111111',
        storedClosingMark: 'RESPUESTA',
      },
      {
        ejercicio: '2a',
        pagina: 2,
        paso: 1,
        pageOrder: 2,
        latex: null,
        lectura: 'DUDOSA',
        resolvedExerciseId: '22222222-2222-4222-8222-222222222222',
        storedClosingMark: null,
      },
    ]);
  });

  it('merges observations onto development steps without requiring a separate observation table', () => {
    const ordered = orderStepsForHarness([
      {
        pageNumber: 1,
        steps: [
          { ejercicio: '1', latex: '2x = 4', lectura: 'LEGIBLE' },
          { ejercicio: '1', latex: 'x = 3', lectura: 'LEGIBLE', marcaCierre: 'RESPUESTA' },
          { ejercicio: '2', latex: null, lectura: 'DUDOSA' },
        ],
      },
    ]);

    const rows = mergeObservationsIntoHarnessSteps(ordered, [
      {
        ejercicio: '1',
        pagina: 1,
        paso: 2,
        categoria: 'ERROR_SUSTENTADO',
        detalle: 'División incorrecta en $4 / 2 = 2$.',
      },
    ]);

    expect(rows).toMatchObject([
      {
        pageNumber: 1,
        pageOrder: 1,
        stepState: 'VALIDO',
        verificationDetail: null,
      },
      {
        pageNumber: 1,
        pageOrder: 2,
        stepState: 'ERROR_INICIAL',
        errorTypeCode: 'ERROR_SUSTENTADO',
        verificationDetail: 'División incorrecta en $4 / 2 = 2$.',
      },
      {
        pageNumber: 1,
        pageOrder: 3,
        stepState: 'DUDA_LECTURA',
        errorTypeCode: 'LECTURA_DUDOSA',
      },
    ]);

    expect(stepStateToObservationCategory('ERROR_INICIAL')).toBe(
      'ERROR_SUSTENTADO',
    );
    expect(stepStateToObservationCategory('NO_VERIFICABLE')).toBe(
      'PROCEDIMIENTO_POR_REVISAR',
    );
    expect(stepStateToObservationCategory('DUDA_LECTURA')).toBe(
      'DUDA_DE_LECTURA',
    );
    expect(stepStateToObservationCategory('VALIDO')).toBeNull();
  });
});
