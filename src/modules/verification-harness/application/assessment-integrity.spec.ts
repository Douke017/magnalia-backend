import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import { createReportStepRoutingIndex } from '../domain/exercise-partitioner.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';
import {
  normalizeComparisonSteps,
  mergeObservationsIntoHarnessSteps,
  orderTranscribedStepsForHarness,
  withReportContinuity,
} from '../domain/harness-step-ordering.js';
import {
  compareBookletResults,
  type CompareBookletResultsInput,
} from './compare-booklet-results.js';
import type {
  ComparisonResult,
  ModelItemVerdict,
} from './ports/verification.port.js';

function entry(label: string, parent: string | null = null): ReferenceEntry {
  return {
    ejercicioId: 'id-' + label,
    ejercicio: label,
    claveEjercicio: label,
    clavePadre: parent,
    pasos: [{ numero: 1, latex: 'x=4' }],
    criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
  };
}

function line(ejercicio: string, pagina = 1): TranscribedStep {
  return { ejercicio, pagina, paso: 1, lectura: 'LEGIBLE', latex: 'x=4' };
}

function correct(label: string, source = label, pagina = 1): ModelItemVerdict {
  return {
    ejercicioId: 'id-' + label,
    estado: 'CORRECTO',
    motivo: 'Equivalente.',
    resultadoLeido: 'x=4',
    evidencia: { ejercicio: source, pagina, paso: 1 },
  };
}

const family = [
  { ...entry('1'), criterioResultado: null },
  entry('1a', '1'),
  entry('1b', '1'),
];
const steps = [line('1'), { ...line('1a'), latex: 'x=8' }, line('1b')];
function evaluate(
  verdicts: ModelItemVerdict[],
  options: Partial<CompareBookletResultsInput> = {},
  observations: ComparisonResult['observations'] = [],
) {
  return compareBookletResults(
    { compare: async () => ({ model: 'controlled', observations, verdicts }) },
    {
      referenceEntries: family,
      transcription: steps,
      completePages: true,
      referenceId: 'v1',
      version: 1,
      maximumScore: 10,
      rubric: [{ nombre: 'General', descripcion: 'Justifica el resultado.' }],
      ...options,
    },
  );
}

it.each([false, true])(
  'keeps shared evidence ineligible after selecting a single child (persisted=%s)',
  async (persisted) => {
    const transcription = persisted
      ? steps.map((step) => ({
          ...step,
          pasoId: 'step-' + step.ejercicio,
          ejercicioId: 'id-' + step.ejercicio,
        }))
      : steps;
    const verdicts = [correct('1a', '1'), correct('1b')];
    const full = await evaluate(verdicts, { transcription });
    const edit = await evaluate(verdicts, {
      transcription,
      targetExerciseId: 'id-1a',
    });
    expect(full.assessment.items).toMatchObject([
      { puntos: null },
      { puntos: 5 },
    ]);
    expect(edit.assessment.items).toEqual([full.assessment.items[0]]);
    expect(edit.estimatedScore).toBeNull();
    const onlyChild = await evaluate(verdicts, {
      transcription,
      targetExerciseId: 'id-1a',
      referenceEntries: family.slice(0, 2),
    });
    expect(onlyChild.estimatedScore).toBe(5);
  },
);

it('holds a contradictory final answer but accepts a later explicit correction', async () => {
  const error = {
    ejercicio: '1a',
    pagina: 1,
    paso: 1,
    categoria: 'ERROR_SUSTENTADO' as const,
    detalle: 'El resultado final es incorrecto.',
  };
  const verdicts = [correct('1a'), correct('1b')];
  const result = await evaluate(verdicts, {}, [error]);
  expect(result.assessment.items).toMatchObject([
    { estado: 'PENDIENTE', puntos: null, evidencia: verdicts[0]!.evidencia },
    { puntos: 5 },
  ]);
  expect(result.estimatedScore).toBeNull();
  const fixed = await evaluate(
    [
      { ...correct('1a'), evidencia: { ejercicio: '1a', pagina: 1, paso: 2 } },
      correct('1b'),
    ],
    {
      transcription: [
        steps[1]!,
        { ...line('1a'), paso: 2, marcaCierre: 'RESPUESTA' },
        line('1b'),
      ],
    },
    [error],
  );
  expect(fixed.estimatedScore).toBe(10);
});

it.each(['1b', '1', '99'])(
  'does not keep an unverified pending result from %s',
  async (source) => {
    const result = await evaluate([
      { ...correct('1a', source), estado: 'PENDIENTE' },
      correct('1b'),
    ]);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE',
      motivo: 'Equivalente.',
      puntos: null,
      evidencia: null,
      resultadoLeido: null,
    });
  },
);

it('applies a specific rule only to the covered sibling', async () => {
  const result = await evaluate([correct('1a'), correct('1b')], {
    rubric: [
      {
        nombre: 'Solo A',
        descripcion: 'Justificación',
        alcance: 'SPECIFIC',
        ejercicios: ['1 (a)'],
      },
    ],
  });
  expect(result.assessment.items).toMatchObject([
    { puntos: 5 },
    {
      estado: 'PENDIENTE',
      puntos: null,
      motivo: expect.stringContaining('criterios'),
    },
  ]);
  expect(result.estimatedScore).toBeNull();
});

it.each(['RESPUESTA', 'LIMITE_VISIBLE'] as const)(
  'quarantines an unlabelled prefix after %s across pages',
  async (marcaCierre) => {
    const referenceEntries = [entry('1'), entry('2')];
    const closed = { ...line('1'), marcaCierre, latex: 'x=7' };
    const prefix = [
      line('Sin identificar', 2),
      {
        ...line('Sin identificar', 2),
        paso: 2,
        marcaCierre: 'RESPUESTA' as const,
      },
    ];
    const transcription = [closed, ...prefix, line('2', 2)];
    const ordered = orderTranscribedStepsForHarness(
      transcription,
      referenceEntries,
    );
    expect(ordered.map((step) => step.resolvedExerciseId)).toEqual([
      'id-1',
      null,
      null,
      'id-2',
    ]);
    const stored = ordered.map((step, index) => ({
      ...transcription[index]!,
      pasoId: 'step-' + index,
      ejercicioId: step.resolvedExerciseId,
    }));
    const report = withReportContinuity(stored, referenceEntries);
    expect(report.map((step) => step.continuityReviewFor)).toEqual([
      undefined,
      '1',
      '1',
      undefined,
    ]);
    const result = await evaluate(
      [correct('1', 'Sin identificar', 2), correct('2', '2', 2)],
      {
        referenceEntries,
        transcription,
      },
    );
    expect(result.assessment.items).toMatchObject([
      { puntos: null },
      { puntos: 5 },
    ]);
    const open = await evaluate(
      [correct('1', 'Sin identificar', 2), correct('2', '2', 2)],
      {
        referenceEntries,
        transcription: [line('1'), prefix[0]!, line('2', 2)],
      },
    );
    expect(open.estimatedScore).toBe(10);
    const explicit = await evaluate(
      [correct('1', '1', 2), correct('2', '2', 2)],
      {
        referenceEntries,
        transcription: [
          closed,
          { ...line('1', 2), marcaCierre: 'RESPUESTA' },
          line('2', 2),
        ],
      },
    );
    expect(explicit.estimatedScore).toBe(10);
  },
);

it('keeps uncovered siblings out of model input and rejects observations about them', async () => {
  const result = await compareBookletResults(
    {
      compare: async (input) => {
        expect(input.referenceEntries.map((entry) => entry.ejercicio)).toEqual([
          '1',
          '1a',
        ]);
        expect(input.transcription.map((step) => step.ejercicio)).toEqual([
          '1',
          '1a',
        ]);
        expect(input.transcription[0]?.ownershipKind).toBe('FAMILY_SHARED');
        return {
          model: 'controlled',
          observations: [
            {
              ejercicio: '1b',
              pagina: 1,
              paso: 1,
              categoria: 'ERROR_SUSTENTADO',
              detalle: 'Error ajeno.',
            },
          ],
          verdicts: [correct('1a', '1'), correct('1b')],
        };
      },
    },
    {
      referenceEntries: family,
      transcription: steps,
      completePages: true,
      referenceId: 'v1',
      version: 1,
      maximumScore: 10,
      rubric: [
        { nombre: 'Solo A', descripcion: 'Justificación', ejercicios: ['1a'] },
      ],
    },
  );
  expect(result.model).toBe('controlled');
  expect(result.observations).toEqual([]);
  expect(result.resolvedSteps).toHaveLength(3);
  expect(result.assessment.items.map((item) => item.puntos)).toEqual([
    null,
    null,
  ]);
});

it('preserves a pending pointer and legible result when the step belongs to the item', async () => {
  const result = await evaluate([
    { ...correct('1a'), estado: 'PENDIENTE', resultadoLeido: null },
  ]);
  expect(result.assessment.items[0]).toMatchObject({
    estado: 'PENDIENTE',
    puntos: null,
    evidencia: { ejercicio: '1a', pagina: 1, paso: 1 },
    resultadoLeido: 'x=8',
  });
});

it('does not call the model with only a shared heading', async () => {
  const result = await evaluate([correct('1a', '1')], {
    transcription: [line('1')],
    targetExerciseId: 'id-1a',
  });
  expect(result.model).toBeNull();
  expect(result.assessment.items[0]).toMatchObject({
    estado: 'PENDIENTE',
    puntos: null,
  });
});

it('routes a stored second-page step to its own report card without relying on verdict evidence', () => {
  const linked = {
    ...line('Sin identificar', 2),
    pasoId: 'step-2',
    ejercicioId: 'id-1b',
  };
  const routing = createReportStepRoutingIndex({
    referenceLabels: family.map((item) => item.ejercicio),
    assessmentItems: family.slice(1).map(({ ejercicioId, ejercicio }) => ({
      ejercicioId,
      ejercicio,
      evidencia: null,
    })),
    transcription: [
      { ...line('1a'), ejercicioId: 'id-1a', marcaCierre: 'RESPUESTA' },
      linked,
    ],
  });
  expect(routing.resolveTarget(linked.ejercicio, linked)).toEqual({
    cardKey: '1b',
    displayKeyOrLabel: '1b',
    unassignedReview: false,
  });
});

it('keeps a persisted link after a closed page even with a stale review hint', async () => {
  const transcription = [
    { ...line('1a'), marcaCierre: 'RESPUESTA' as const },
    {
      ...line('Sin identificar', 2),
      ejercicioId: 'id-1b',
      continuityReviewFor: '1a',
    },
    { ...line('Sin identificar', 2), paso: 2 },
  ];
  const selected = await evaluate(
    [
      {
        ...correct('1b'),
        evidencia: { ejercicio: 'Sin identificar', pagina: 2, paso: 2 },
      },
    ],
    { transcription, targetExerciseId: 'id-1b' },
  );
  expect(selected.resolvedSteps.map((step) => step.resolvedExerciseId)).toEqual(
    ['id-1b', 'id-1b'],
  );
  expect(selected.resolvedSteps.some((step) => step.continuityReviewFor)).toBe(
    false,
  );
  expect(selected.assessment.items[0]?.puntos).toBe(5);
});

it.each(['INCORRECTO', 'PENDIENTE'] as const)(
  'retains a common mathematical diagnosis with the second child %s',
  async (estado) => {
    const observation = {
      ejercicio: '1',
      pagina: 1,
      paso: 1,
      categoria: 'ERROR_SUSTENTADO' as const,
      detalle: 'El determinante es -2, no 2.',
    };
    const result = await evaluate(
      [
        { ...correct('1a'), estado: 'INCORRECTO', resultadoLeido: 'x=8' },
        { ...correct('1b'), estado, resultadoLeido: 'x=8' },
      ],
      {
        transcription: [line('1'), steps[1]!, { ...line('1b'), latex: 'x=8' }],
      },
      [observation],
    );
    expect(result.assessment.items.map((item) => item.estado)).toEqual([
      'INCORRECTO',
      estado,
    ]);
    expect(result.observations).toContainEqual({
      ...observation,
      categoria:
        estado === 'PENDIENTE'
          ? 'PROCEDIMIENTO_POR_REVISAR'
          : 'ERROR_SUSTENTADO',
    });
  },
);

it('routes a misread page prefix only with a unique matching question and adjacent siblings', async () => {
  const prompt = String.raw`\lim_{x \to 0} \frac{1 - \cos x}{x \operatorname{sen} x}`;
  const referenceEntries = [
    entry('1'),
    entry('3a', '3'),
    {
      ...entry('3b', '3'),
      enunciado: '\\text{Calcula el límite: } ' + prompt + '.',
    },
    entry('3c', '3'),
  ];
  const transcription = [
    { ...line('1'), marcaCierre: 'RESPUESTA' as const },
    { ...line('3a'), marcaCierre: 'RESPUESTA' as const },
    {
      ...line('1', 2),
      latex: String.raw`\lim_{x\to0}\frac{1-\cos x}{x\cdot\operatorname{sen}x}`,
      paso: 2,
    },
    { ...line('1', 2), paso: 3 },
    line('c', 2),
  ];
  const evaluateTarget = (
    entries: ReferenceEntry[],
    steps: TranscribedStep[],
  ) =>
    evaluate([], {
      transcription: steps,
      referenceEntries: entries,
      targetExerciseId: 'id-1',
    });
  const result = await evaluateTarget(referenceEntries, transcription);
  expect(result.resolvedSteps).toHaveLength(1);
  const target = await evaluate([], {
    transcription,
    referenceEntries,
    targetExerciseId: 'id-3b',
  });
  expect(target.resolvedSteps.map((s) => [s.ejercicio, s.paso])).toEqual([
    ['1', 2],
    ['1', 3],
  ]);
  const duplicates = [
    { ...entry('1'), enunciado: prompt },
    ...referenceEntries.slice(1),
  ];
  expect(
    (await evaluateTarget(duplicates, transcription)).resolvedSteps,
  ).toHaveLength(3);
  const conflicting = transcription.map((step, index) =>
    index === 2
      ? { ...step, latex: prompt.replace('1 -', '2\\cdot 3 -') }
      : step,
  );
  const differentQuestion = referenceEntries.map((item) =>
    item.claveEjercicio === '3b'
      ? { ...item, enunciado: prompt.replace('1 -', '23 -') }
      : item,
  );
  expect(
    (await evaluateTarget(differentQuestion, conflicting)).resolvedSteps,
  ).toHaveLength(3);
  const otherInciso = transcription.map((step, index) =>
    index === 2 || index === 3 ? { ...step, ejercicio: 'a)' } : step,
  );
  const notB = await evaluate([], {
    transcription: otherInciso,
    referenceEntries,
    targetExerciseId: 'id-3b',
  });
  expect(notB.resolvedSteps).toHaveLength(0);
  const stored = transcription.map((s) =>
    s.ejercicio === '1' ? { ...s, ejercicioId: 'id-1' } : s,
  );
  expect(
    (await evaluateTarget(referenceEntries, stored)).resolvedSteps,
  ).toHaveLength(3);
  expect(
    (await evaluateTarget(referenceEntries, transcription.slice(0, -1)))
      .resolvedSteps,
  ).toHaveLength(3);
});

it('keeps a diagnosis on an unassigned continuation as review only, including the persisted detail', async () => {
  const detail = 'Comprobar el denominador de la fracción.';
  const result = await evaluate(
    [correct('1a'), correct('1b')],
    {
      transcription: [
        { ...line('1a'), marcaCierre: 'RESPUESTA' },
        line('Sin identificar', 2),
        line('1b', 2),
      ],
    },
    [
      {
        ejercicio: 'Sin identificar',
        pagina: 2,
        paso: 1,
        categoria: 'ERROR_SUSTENTADO',
        detalle: detail,
      },
    ],
  );
  expect(result.assessment.items[0]?.puntos).toBeNull();
  expect(
    result.observations.filter((o) => o.ejercicio === 'Sin identificar'),
  ).toEqual([
    expect.objectContaining({
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
      detalle: detail,
    }),
  ]);
  const rows = mergeObservationsIntoHarnessSteps(
    result.resolvedSteps,
    result.observations,
  );
  expect(rows[1]).toMatchObject({
    exerciseId: null,
    verificationDetail: detail,
    stepState: 'NO_VERIFICABLE',
  });
});

it('retains a shared heading with no parent row through storage, selective normalization and reports', async () => {
  const referenceEntries = family.slice(1);
  const initial = await evaluate([correct('1a'), correct('1b')], {
    referenceEntries,
  });
  const rows = mergeObservationsIntoHarnessSteps(
    initial.resolvedSteps,
    initial.observations,
  );
  expect(rows[0]).toMatchObject({ exerciseId: null, sharedFamilyKey: '1' });
  const stored = steps.map((step, i) => ({
    ...step,
    pasoId: 'step-' + i,
    ejercicioId: rows[i]!.exerciseId,
    ...(i === 0
      ? { ownershipKind: 'FAMILY_SHARED' as const, resolvedFamilyKey: '1' }
      : {}),
  }));
  const selected = await evaluate([correct('1a')], {
    referenceEntries,
    targetExerciseId: 'id-1a',
    transcription: normalizeComparisonSteps(stored),
  });
  expect(selected.resolvedSteps.map((s) => s.ownershipKind)).toEqual([
    'FAMILY_SHARED',
    'ITEM',
  ]);
  const index = createReportStepRoutingIndex({
    transcription: stored,
    referenceLabels: ['1a', '1b'],
    assessmentItems: initial.assessment.items,
  });
  expect(index.resolveTarget('1', stored[0])).toMatchObject({
    cardKey: '1',
    unassignedReview: false,
  });
});
