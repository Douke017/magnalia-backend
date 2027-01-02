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

  it.each([false, true])('orders pages and carries only open work across pages (closed=%s)', closed => {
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
              ...(closed ? { marcaCierre: 'LIMITE_VISIBLE' as const } : {}),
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
        ...(closed ? { marcaCierre: 'LIMITE_VISIBLE' } : {}),
        resolvedExerciseId: '11111111-1111-4111-8111-111111111111',
        storedClosingMark: closed ? 'FINAL' : null,
      },
      {
        ejercicio: 'Sin identificar',
        pagina: 2,
        paso: 1,
        pageOrder: 1,
        latex: 'x = 2',
        lectura: 'LEGIBLE',
        marcaCierre: 'RESPUESTA',
        resolvedExerciseId: closed ? null : '11111111-1111-4111-8111-111111111111',
        ...(closed ? { continuityReviewFor: '1' } : {}),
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

it('uses an explicit local heading inside a shared block without assigning a bare variable', () => {
  const reference = ['2a', '2b'].map(key => ({ ejercicioId: key, claveEjercicio: key, clavePadre: '2' }));
  const steps = orderStepsForHarness([
    { pageNumber: 1, steps: [
      { ejercicio: '2', lectura: 'LEGIBLE', latex: 'b=9' },
      { ejercicio: '2', lectura: 'LEGIBLE', latex: '\\text{b)}\\quad x+5' },
      { ejercicio: '2', lectura: 'LEGIBLE', latex: 'x+5=6' },
    ] },
    { pageNumber: 2, steps: [
      { ejercicio: 'Sin identificar', lectura: 'LEGIBLE', latex: 'x=1' },
      { ejercicio: '2a', lectura: 'LEGIBLE', latex: 'y=4' },
    ] },
  ], reference);
  expect(steps.map(s => s.resolvedExerciseId)).toEqual([null, '2b', '2b', '2b', '2a']);
  expect(steps[1]?.ejercicio).toBe('2');
});

it('limits inline letter headings to the indicated family and the open block', () => {
  const reference = ['6a', '6b', '7a'].map(key =>
    ({ ejercicioId: key, claveEjercicio: key, clavePadre: key[0]! }));
  const steps = orderStepsForHarness([{ pageNumber: 1, steps: [
    { ejercicio: '6', lectura: 'LEGIBLE', latex: 'a) \\lim_{u\\to 1}u' },
    { ejercicio: '6', lectura: 'LEGIBLE', latex: '1', marcaCierre: 'RESPUESTA' },
    { ejercicio: '6', lectura: 'LEGIBLE', latex: 'a+1' },
    { ejercicio: '6', lectura: 'LEGIBLE', latex: 'b) v=2', ejercicioId: null },
    { ejercicio: '6', lectura: 'LEGIBLE', latex: 'd) v=4' },
  ] }], reference);
  expect(steps.map(s => s.resolvedExerciseId)).toEqual(['6a', '6a', null, null, null]);
});

it.each([['a)', 'x=2'], ['3', 'a) x=2']])(
  'uses the same resolved inciso for closure and continuity (%s, %s)',
  (ejercicio, latex) => {
    const reference = ['3', '3a', '3b', '4', '4a', '4b', '5'].map(key => ({
      ejercicioId: 'id-' + key, claveEjercicio: key, clavePadre: key.length > 1 ? key[0]! : null,
    }));
    const row = { lectura: 'LEGIBLE' as const, latex: 'x=1' };
    const first = { pageNumber: 1, steps: [
      { ...row, ejercicio: '3b', marcaCierre: 'RESPUESTA' as const },
      { ...row, ejercicio: '3' },
      { ...row, ejercicio, latex, marcaCierre: 'RESPUESTA' as const },
      { ...row, ejercicio: '5' },
    ] };
    const prefix = { ...row, ejercicio: '3' };
    const ordered = orderStepsForHarness([first, { pageNumber: 2, steps: [prefix] }], reference);
    expect(ordered[2]?.resolvedExerciseId).toBe('id-3a');
    expect(ordered[4]).toMatchObject({ resolvedExerciseId: null, continuityReviewFor: '5' });
    const linked = orderStepsForHarness([first, { pageNumber: 2, steps: [
      { ...prefix, ejercicioId: 'id-3b' }, { ...row, ejercicio: 'Sin identificar' },
    ] }], reference);
    expect(linked.slice(4).map(step => step.resolvedExerciseId)).toEqual(['id-3b', 'id-3b']);
  },
);
