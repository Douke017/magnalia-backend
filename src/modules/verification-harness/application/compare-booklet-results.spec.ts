import {
  type BookletComparator,
  InvalidBookletResultError,
} from './ports/verification.port.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import { compareBookletResults } from './compare-booklet-results.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';

const referenceEntries: ReferenceEntry[] = [{
  ejercicioId: 'exercise-3a',
  ejercicio: '3a',
  claveEjercicio: '3a',
  clavePadre: '3',
  pasos: [{ numero: 1, latex: 'x=2' }],
  criterioResultado: { resultadoEsperado: 'x=2', puntajeMaximo: 2 },
}];
const transcription: TranscribedStep[] = [
  { ejercicio: '3 (a)', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
];
const input = { referenceId: 'reference-version', referenceEntries, transcription,
  version: 3, maximumScore: 2, completePages: true };

it('compares and scores using only the academic input and the comparator port', async () => {
  const compare = vi.fn<BookletComparator['compare']>().mockResolvedValue({
    model: ' test-comparator ',
    observations: [
      { ejercicio: '3a', pagina: 1, paso: 1, categoria: 'ERROR_SUSTENTADO', detalle: ' Revisar el resultado. ' },
      { ejercicio: '3a', pagina: 1, paso: 9, categoria: 'ERROR_SUSTENTADO', detalle: ' Sin ancla. ' },
    ],
    verdicts: [{
      ejercicioId: 'exercise-3a', estado: 'INCORRECTO', motivo: 'El valor esperado es 2.',
      resultadoLeido: 'x=1', evidencia: { ejercicio: '3a', pagina: 1, paso: 1 },
    }],
  });
  const result = await compareBookletResults({ compare }, input);
  expect(compare).toHaveBeenCalledExactlyOnceWith({ referenceEntries, transcription, completePages: true });
  expect(result).toMatchObject({
    model: 'test-comparator',
    assessment: {
      referenciaVersion: 'reference-version',
      cuadernilloVersion: 3,
      subtotal: { puntos: 0, puntajeMaximo: 2 },
      items: [{ ejercicioId: 'exercise-3a', puntos: 0, estado: 'INCORRECTO',
        evidencia: { ejercicio: '3 (a)', pagina: 1, paso: 1 } }],
    },
    estimatedScore: 0,
  });
  expect(result.observations).toEqual([
    { ejercicio: '3 (a)', pagina: 1, paso: 1, categoria: 'ERROR_SUSTENTADO', detalle: 'Revisar el resultado.' },
  ]);
});

it('continues to reject an invalid comparison response', async () => {
  await expect(compareBookletResults({
    compare: async () => ({ model: ' ', observations: [], verdicts: [] }),
  }, input)).rejects.toBeInstanceOf(InvalidBookletResultError);
});

it.each([false, true])('allows manual review without a comparator when every step is unreadable (empty=%s)', async empty => {
  const compare = vi.fn<BookletComparator['compare']>();
  const unreadable: TranscribedStep[] = empty ? [] : [
    { ejercicio: '3a', pagina: 1, paso: 1, lectura: 'DUDOSA', latex: null },
  ];
  const result = await compareBookletResults({compare}, {...input, transcription:unreadable});
  expect(compare).not.toHaveBeenCalled();
  expect(result.model).toBeNull();
  expect(result.observations).toHaveLength(empty ? 0 : 1);
  expect(result.assessment.items).toMatchObject([{ejercicioId:'exercise-3a',estado:'PENDIENTE',puntos:null,puntajeMaximo:2}]);
  expect(result.estimatedScore).toBeNull();
});

it('evaluates multiple exercise families with bounded concurrency, skips unreadable families, and forwards academic context', async () => {
  const multiFamilyReference: ReferenceEntry[] = [
    {
      ejercicioId: 'ex-1',
      ejercicio: '1',
      claveEjercicio: '1',
      clavePadre: null,
      enunciado: 'Resolver 2x = 8.',
      elementoCompetencia: 'EC1: Ecuaciones lineales.',
      pasos: [{ numero: 1, latex: 'x = 4' }],
      criterioResultado: { resultadoEsperado: 'x = 4', puntajeMaximo: 3 },
    },
    {
      ejercicioId: 'ex-2',
      ejercicio: '2',
      claveEjercicio: '2',
      clavePadre: null,
      enunciado: 'Calcular derivada.',
      elementoCompetencia: 'EC2: Derivación.',
      pasos: [{ numero: 1, latex: '2x' }],
      criterioResultado: { resultadoEsperado: '2x', puntajeMaximo: 3 },
    },
    {
      ejercicioId: 'ex-3-parent',
      ejercicio: '3',
      claveEjercicio: '3',
      clavePadre: null,
      enunciado: 'Dada la matriz A:',
      elementoCompetencia: 'EC3: Álgebra matricial.',
      pasos: [{ numero: 1, latex: 'A = I_2' }],
      criterioResultado: null,
    },
    {
      ejercicioId: 'ex-3a',
      ejercicio: '3a',
      claveEjercicio: '3a',
      clavePadre: '3',
      enunciado: 'Hallar det(A).',
      elementoCompetencia: 'EC3: Álgebra matricial.',
      pasos: [{ numero: 1, latex: '\\det(A) = 1' }],
      criterioResultado: { resultadoEsperado: '1', puntajeMaximo: 4 },
    },
  ];

  const multiTranscription: TranscribedStep[] = [
    { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x = 4' },
    { ejercicio: '2', pagina: 1, paso: 1, lectura: 'DUDOSA', latex: null },
    { ejercicio: '3a', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: '\\det(A) = 1' },
  ];

  const compare = vi
    .fn<BookletComparator['compare']>()
    .mockImplementation(async (callInput) => {
      const target = callInput.referenceEntries.at(-1)!;
      return {
        model: 'gemini-4-hydrogen',
        observations: [],
        verdicts: [
          {
            ejercicioId: target.ejercicioId,
            estado: 'CORRECTO',
            motivo: 'Equivalente al resultado esperado.',
            resultadoLeido: callInput.transcription[0]!.latex,
            evidencia: {
              pagina: callInput.transcription[0]!.pagina,
              paso: callInput.transcription[0]!.paso,
              ejercicio: callInput.transcription[0]!.ejercicio,
            },
          },
        ],
      };
    });

  const result = await compareBookletResults(
    { compare },
    {
      subject: { codigo: 'MAT-103', nombre: 'Álgebra Lineal' },
      rubric: [{ nombre: 'Rigor', descripcion: 'Justificar cada paso.' }],
      referenceEntries: multiFamilyReference,
      transcription: multiTranscription,
      referenceId: 'ref-multi',
      version: 1,
      maximumScore: 10,
      completePages: true,
      concurrency: 2,
    },
  );

  expect(compare).toHaveBeenCalledTimes(2);
  expect(compare.mock.calls[0]?.[0]).toMatchObject({
    subject: { codigo: 'MAT-103', nombre: 'Álgebra Lineal' },
    competencyElements: ['EC1: Ecuaciones lineales.'],
  });
  expect(compare.mock.calls[1]?.[0]).toMatchObject({
    subject: { codigo: 'MAT-103', nombre: 'Álgebra Lineal' },
    parentPrompt: 'Dada la matriz A:',
    competencyElements: ['EC3: Álgebra matricial.'],
  });
  expect(result.estimatedScore).toBeNull();
  expect(result.assessment.subtotal).toEqual({ puntos: 7, puntajeMaximo: 7 });
  expect(result.assessment.items.map((i) => [i.ejercicio, i.estado, i.puntos])).toEqual([
    ['1', 'CORRECTO', 3],
    ['2', 'PENDIENTE', null],
    ['3a', 'CORRECTO', 4],
  ]);
});

it('stops scheduling remaining family partitions when shouldStop signals lease loss', async () => {
  let stopRequested = false;
  const compare = vi.fn<BookletComparator['compare']>(async (input) => {
    stopRequested = true;
    return {
      model: 'gemini-4-hydrogen',
      observations: [],
      verdicts: input.referenceEntries
        .filter((entry) => entry.criterioResultado)
        .map((entry) => ({
          ejercicioId: entry.ejercicioId,
          estado: 'CORRECTO' as const,
          motivo: 'Resultado coincidente.',
          resultadoLeido: entry.criterioResultado?.resultadoEsperado ?? null,
          evidencia: null,
        })),
    };
  });

  const result = await compareBookletResults(
    { compare },
    {
      referenceId: 'ref-stop',
      version: 1,
      maximumScore: 10,
      completePages: true,
      concurrency: 1,
      shouldStop: () => stopRequested,
      referenceEntries: [
        {
          ejercicioId: 'ex-1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=1' }],
          criterioResultado: { resultadoEsperado: 'x=1', puntajeMaximo: 5 },
        },
        {
          ejercicioId: 'ex-2',
          ejercicio: '2',
          claveEjercicio: '2',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'y=2' }],
          criterioResultado: { resultadoEsperado: 'y=2', puntajeMaximo: 5 },
        },
      ],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
        { ejercicio: '2', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'y=2' },
      ],
    },
  );

  expect(compare).toHaveBeenCalledTimes(1);
  expect(result.cancelled).toBe(true);
  expect(result.model).toBeNull();
});

it('does not invoke the comparator at all when cancellation is already active before starting', async () => {
  const compare = vi.fn<BookletComparator['compare']>();
  const result = await compareBookletResults(
    { compare },
    {
      ...input,
      shouldStop: () => true,
    },
  );
  expect(compare).not.toHaveBeenCalled();
  expect(result.cancelled).toBe(true);
  expect(result.estimatedScore).toBeNull();
});

it('prevents a single unidentified line from triggering comparator calls or awarding double points across exercises', async () => {
  const compare = vi.fn<BookletComparator['compare']>();
  const result = await compareBookletResults(
    { compare },
    {
      referenceId: 'ref-unidentified',
      version: 1,
      maximumScore: 10,
      completePages: true,
      referenceEntries: [
        {
          ejercicioId: 'ex-1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=5' }],
          criterioResultado: { resultadoEsperado: 'x=5', puntajeMaximo: 5 },
        },
        {
          ejercicioId: 'ex-2',
          ejercicio: '2',
          claveEjercicio: '2',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=5' }],
          criterioResultado: { resultadoEsperado: 'x=5', puntajeMaximo: 5 },
        },
      ],
      transcription: [
        {
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 1,
          lectura: 'LEGIBLE',
          latex: 'x=5',
        },
      ],
    },
  );

  expect(compare).not.toHaveBeenCalled();
  expect(result.estimatedScore).toBeNull();
  expect(result.assessment.subtotal).toBeNull();
  expect(result.assessment.items.map((i) => [i.estado, i.puntos])).toEqual([
    ['PENDIENTE', null],
    ['PENDIENTE', null],
  ]);
});

it('isolates verdicts and observations strictly within each family and rejects contradictory labels like 99', async () => {
  const compare = vi.fn<BookletComparator['compare']>(async (partitionInput) => {
    const firstId = partitionInput.referenceEntries[0]?.ejercicioId;
    if (firstId === 'ex-1') {
      return {
        model: 'gemini-4-hydrogen',
        verdicts: [
          {
            ejercicioId: 'ex-1',
            estado: 'CORRECTO',
            motivo: 'Válido.',
            resultadoLeido: 'x=1',
            evidencia: { ejercicio: '1', pagina: 1, paso: 1 },
          },
          {
            ejercicioId: 'ex-2',
            estado: 'CORRECTO',
            motivo: 'Intruso de otra familia.',
            resultadoLeido: 'y=2',
            evidencia: { ejercicio: '2', pagina: 2, paso: 1 },
          },
        ],
        observations: [
          {
            ejercicio: '2',
            pagina: 2,
            paso: 1,
            categoria: 'ERROR_SUSTENTADO',
            detalle: 'Observación ajena a la familia 1.',
          },
          {
            ejercicio: '99',
            pagina: 1,
            paso: 1,
            categoria: 'ERROR_SUSTENTADO',
            detalle: 'Etiqueta contradictoria en misma página y paso.',
          },
        ],
      };
    }
    return {
      model: 'gemini-4-hydrogen',
      verdicts: [
        {
          ejercicioId: 'ex-2',
          estado: 'CORRECTO',
          motivo: 'Intenta citar continuación de familia 1.',
          resultadoLeido: 'x=1',
          evidencia: { ejercicio: 'Sin identificar', pagina: 1, paso: 1 },
        },
      ],
      observations: [],
    };
  });

  const result = await compareBookletResults(
    { compare },
    {
      referenceId: 'ref-isolation',
      version: 1,
      maximumScore: 10,
      completePages: true,
      referenceEntries: [
        {
          ejercicioId: 'ex-1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=1' }],
          criterioResultado: { resultadoEsperado: 'x=1', puntajeMaximo: 5 },
        },
        {
          ejercicioId: 'ex-2',
          ejercicio: '2',
          claveEjercicio: '2',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'y=2' }],
          criterioResultado: { resultadoEsperado: 'y=2', puntajeMaximo: 5 },
        },
      ],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
        { ejercicio: 'Sin identificar', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
        { ejercicio: '2', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: 'y=0' },
      ],
    },
  );

  expect(result.estimatedScore).toBeNull();
  expect(result.observations).toEqual([]);
  expect(result.assessment.items.map((i) => [i.ejercicio, i.estado, i.puntos])).toEqual([
    ['1', 'CORRECTO', 5],
    ['2', 'PENDIENTE', null],
  ]);
});

it('skips comparator calls and leaves items PENDIENTE when rubric has zero applicable rules for a family', async () => {
  const compare = vi.fn<BookletComparator['compare']>();
  const result = await compareBookletResults(
    { compare },
    {
      ...input,
      requireRubricCoverage: true,
      rubric: [
        {
          nombre: 'Solo Límites',
          descripcion: 'Regla sin ejercicios vinculados.',
          alcance: 'SPECIFIC',
          ejercicios: [],
        },
      ],
    },
  );

  expect(compare).not.toHaveBeenCalled();
  expect(result.estimatedScore).toBeNull();
  expect(result.assessment.items[0]).toMatchObject({
    estado: 'PENDIENTE',
    puntos: null,
  });
  expect(result.assessment.items[0]?.motivo).toContain('rúbrica');
});

it('softens the category and retains the original diagnosis when a later answer makes a verdict unsafe', async () => {
  const anchor = { ejercicio: '3a', pagina: 1, paso: 1 };
  const result = await compareBookletResults({
    compare: async () => ({
      model: 'test',
      observations: [{ ...anchor, categoria: 'ERROR_SUSTENTADO', detalle: 'Cambiaste el signo.' }],
      verdicts: [{ ejercicioId: 'exercise-3a', estado: 'INCORRECTO', motivo: 'Signo erróneo.',
        resultadoLeido: 'x=1', evidencia: anchor }],
    }),
  }, { ...input, transcription: [
    { ...anchor, lectura: 'LEGIBLE', latex: 'x=1', marcaCierre: 'RESPUESTA' },
    { ...anchor, paso: 2, lectura: 'LEGIBLE', latex: 'x=-1', marcaCierre: 'RESPUESTA' },
  ] });
  expect(result.assessment.items[0]).toMatchObject({ estado: 'PENDIENTE', puntos: null });
  expect(result.observations).toEqual([
    { ...anchor, categoria: 'PROCEDIMIENTO_POR_REVISAR', detalle: 'Cambiaste el signo.' },
  ]);
});

it('flags an unknown subheading once and never assigns it to the missing sibling', async () => {
  const compare = vi.fn<BookletComparator['compare']>();
  const result = await compareBookletResults({ compare }, {
    ...input,
    transcription: [
      { ejercicio: 'd', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: 'y + 1' },
      { ejercicio: 'd', pagina: 2, paso: 2, lectura: 'LEGIBLE', latex: 'y=2' },
    ],
  });
  expect(compare).not.toHaveBeenCalled();
  expect(result.assessment.items[0]).toMatchObject({ estado: 'PENDIENTE', puntos: null });
  expect(result.observations).toMatchObject([
    { ejercicio: 'd', pagina: 2, paso: 1, categoria: 'PROCEDIMIENTO_POR_REVISAR' },
  ]);
});
