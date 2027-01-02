import { describe, it, expect } from 'vitest';
import { assessBookletResults } from './result-assessment.js';
import { anchorComparisonObservations } from '../domain/pipeline-evidence.js';
import {
  orderTranscribedStepsForHarness,
  prepareComparisonSteps,
  withReportContinuity,
  mergeObservationsIntoHarnessSteps,
} from '../domain/harness-step-ordering.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';

const reference = ['2', '3a', '3b', '4', '5'].map((key) => ({
  ejercicioId: key,
  claveEjercicio: key,
  ejercicio: key,
  clavePadre: key.startsWith('3') ? '3' : null,
  pasos: [{ numero: 1, latex: 'x' }],
  criterioResultado: { resultadoEsperado: 'x', puntajeMaximo: 1 },
}));
function step(
  ejercicio: string,
  pagina: number,
  marcaCierre?: TranscribedStep['marcaCierre'],
): TranscribedStep {
  return {
    ejercicio,
    pagina,
    paso: 1,
    lectura: 'LEGIBLE',
    latex: 'x',
    marcaCierre,
  };
}

const reading = [
  step('2', 1, 'RESPUESTA'),
  step('3a', 1, 'LIMITE_VISIBLE'),
  step('b', 2, 'RESPUESTA'),
  step('4', 2),
  step('2', 3),
  step('3', 3),
  step('Sin identificar', 3),
  step('5', 3),
];

describe('an earlier exercise number at the top of a page', () => {
  it('separates ordinal headings after a false divider without guessing a new exercise', () => {
    const staged = [
      ...reading.slice(0, 3),
      { ...step('4', 2, 'LIMITE_VISIBLE'), latex: String.raw`1.\ f_{(20)} = 7/2` },
      ...Array.from({length: 10}, (_, i) => ({
        ...step('2', 3, i === 9 ? 'RESPUESTA' : undefined),
        latex: i === 0 ? String.raw`\lim_{t\to20} f(t)` : 'a=5',
      })),
      step('3', 3), step('3', 3), step('Sin identificar', 3, 'LIMITE_VISIBLE'), step('5', 3),
    ];
    const ordered = orderTranscribedStepsForHarness(staged, reference);
    expect(ordered[0]?.resolvedExerciseId).toBe('2');
    expect(ordered.at(-1)?.resolvedExerciseId).toBe('5');
    const ambiguous = ordered.slice(4, -1);
    expect(ambiguous).toHaveLength(13);
    for (const row of ambiguous) {
      expect(row.resolvedExerciseId).toBeNull();
      expect(row.continuityReviewFor).toBe('4');
    }
    const persisted = staged.map((row, i) => ({
      ...row, pasoId: 'step-' + i, ejercicioId: ordered[i]!.resolvedExerciseId,
    }));
    const report = withReportContinuity(persisted, reference);
    expect(report.filter(row => row.continuityReviewFor === '4')).toHaveLength(13);
    expect(report[0]).toBe(persisted[0]);
    const confirmed = { ...persisted[4]!, ejercicioId: '2' };
    persisted[4] = confirmed;
    expect(withReportContinuity(persisted, reference)[4]).toBe(confirmed);
    const clean = prepareComparisonSteps(staged, reference);
    expect(anchorComparisonObservations(clean, [])).toMatchObject([
      { categoria: 'PROCEDIMIENTO_POR_REVISAR', pagina: 3, ejercicio: '2' },
    ]);
  });

  it.each(['1.25', 'f(x)=3'])('respects real dividers after %s', latex => {
    const ordered = orderTranscribedStepsForHarness([
      step('2', 1, 'RESPUESTA'), { ...step('4', 2, 'LIMITE_VISIBLE'), latex }, step('2', 3),
    ], reference);
    expect(ordered.at(-1)?.resolvedExerciseId).toBe('2');
  });

  it('quarantines a closed number, a closed family and its continuation without moving any step', () => {
    const ordered = orderTranscribedStepsForHarness(reading, reference);
    expect(ordered.map((s) => s.resolvedExerciseId)).toEqual([
      '2',
      '3a',
      '3b',
      '4',
      null,
      null,
      null,
      '5',
    ]);
    const observations = anchorComparisonObservations(ordered, [
      {
        categoria: 'ERROR_SUSTENTADO',
        ejercicio: '2',
        pagina: 3,
        paso: 2,
        detalle: 'Unsafe',
      },
    ]);
    expect(observations).toMatchObject([
      { categoria: 'PROCEDIMIENTO_POR_REVISAR', pagina: 3, paso: 2 },
    ]);
    const rows = mergeObservationsIntoHarnessSteps(ordered, observations).slice(
      4,
      7,
    );
    expect(rows.map((r) => r.exerciseLabel)).toEqual([
      '2',
      '3',
      'Sin identificar',
    ]);
    expect(rows.map((r) => r.pageOrder)).toEqual([1, 2, 3]);
    for (const row of rows) {
      expect(row).toMatchObject({
        exerciseId: null,
        stepState: 'NO_VERIFICABLE',
        readLatex: 'x',
      });
    }
  });

  it.each(['RESPUESTA', 'LIMITE_VISIBLE'] as const)(
    'resolves inherited labels on both sides of an earlier %s',
    (closing) => {
      const actual = orderTranscribedStepsForHarness(
        [
          step('2', 1),
          step('Sin identificar', 1, closing),
          step('4', 2),
          step('Sin identificar', 2),
          step('2', 3),
          step('Sin identificar', 3),
        ],
        reference.map((item) => ({
          ...item,
          ejercicioId: 'id-' + item.ejercicioId,
        })),
      );
      expect(actual.map((s) => s.resolvedExerciseId)).toEqual([
        'id-2',
        'id-2',
        'id-4',
        'id-4',
        null,
        null,
      ]);
      expect(actual.slice(4).map((s) => s.continuityReviewFor)).toEqual([
        '4',
        '4',
      ]);
      expect(actual[3].ejercicio).toBe('Sin identificar');
    },
  );

  it('breaks inheritance after an unknown explicit label', () => {
    const actual = orderTranscribedStepsForHarness(
      [
        step('2', 1, 'RESPUESTA'),
        step('4', 2),
        step('99', 2),
        step('Sin identificar', 2),
        step('2', 3),
      ],
      reference,
    );
    expect(actual.map((s) => s.resolvedExerciseId)).toEqual([
      '2',
      '4',
      null,
      null,
      '2',
    ]);
    expect(actual.at(-1)?.continuityReviewFor).toBeUndefined();
  });

  it.each(['CORRECTO', 'PENDIENTE'] as const)(
    'keeps a review pointer for %s without changing the earlier score',
    (estado) => {
      const transcription = prepareComparisonSteps(
        reading.map((s, i) =>
          i === 4 ? { ...s, lectura: 'DUDOSA' as const, latex: null } : s,
        ),
        reference,
      );
      const evidence = { ejercicio: '3', pagina: 3, paso: 1 };
      const { assessment } = assessBookletResults({
        reference,
        transcription,
        completePages: true,
        maximum: 5,
        referenceId: 'ref',
        version: 1,
        verdicts: [
          {
            ejercicioId: '2',
            estado: 'CORRECTO',
            resultadoLeido: 'x',
            motivo: 'ok',
            evidencia: { ejercicio: '2', pagina: 1, paso: 1 },
          },
          {
            ejercicioId: '4',
            estado,
            resultadoLeido: 'x',
            motivo: 'Revisa el rótulo.',
            evidencia: evidence,
          },
        ],
      });
      expect(assessment.items[0]).toMatchObject({
        estado: 'CORRECTO',
        puntos: 1,
      });
      expect(assessment.items[3]).toMatchObject({
        estado: 'PENDIENTE',
        puntos: null,
        evidencia: evidence,
      });
      if (estado === 'PENDIENTE')
        expect(assessment.items[3].motivo).toBe('Revisa el rótulo.');
    },
  );

  it.each([
    [step('4', 1), step('2', 2)],
    [
      step('2', 1, 'RESPUESTA'),
      step('4', 2),
      step('Sin identificar', 2, 'RESPUESTA'),
      step('2', 3),
    ],
    [
      step('2', 1, 'RESPUESTA'),
      step('4', 2),
      step('Sin identificar', 2, 'INCONCLUSO'),
      step('2', 3),
    ],
    [step('2', 1, 'RESPUESTA'), step('4', 2, 'LIMITE_VISIBLE'), step('2', 3)],
    [step('2', 1, 'RESPUESTA'), step('4', 2), step('Ejercicio 2', 3)],
    [step('2', 1, 'RESPUESTA'), step('4', 2), step('2', 4)],
    [step('2', 1, 'RESPUESTA'), step('4', 2), step('5', 3), step('2', 3)],
  ])('keeps a genuine exercise or a non-contiguous page (%#)', (...steps) => {
    const ordered = orderTranscribedStepsForHarness(steps, reference);
    expect(ordered.at(-1)?.resolvedExerciseId).toBe('2');
    expect(ordered.some((s) => s.continuityReviewFor)).toBe(false);
  });
});
