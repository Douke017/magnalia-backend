import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import { BookletPipelineService } from './booklet-pipeline.service.js';
import { compareBookletResults } from './compare-booklet-results.js';
import {
  InvalidBookletResultError,
  type BookletComparator,
  type BookletPipelineRepository,
} from './ports/booklet-pipeline.port.js';
import type { ClaimedBookletJob } from './ports/booklets-repository.port.js';
import type { TranscribedStep } from './types/booklets.types.js';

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

it.each([
  { leaseLost: false, status: 'CONSOLIDADO' },
  { leaseLost: true, status: 'DESCARTADO' },
])('persists the pinned comparison only when the worker still holds the lease ($status)', async ({ leaseLost, status }) => {
  const lease: ClaimedBookletJob = {
    jobId: 'job', bookletId: 'booklet', examId: 'exam', leaseToken: 'lease',
    stage: 'COMPARANDO', version: 3, pages: [], attempts: 1, maxAttempts: 3,
  };
  const finalizeComparison = vi.fn<BookletPipelineRepository['finalizeComparison']>().mockResolvedValue(true);
  const repository: BookletPipelineRepository = {
    getInput: async () => ({
      referenceId: input.referenceId, referenceEntries, completePages: true, rubric: [],
      report: {
        bookletId: lease.bookletId, version: 3,
        exam: { title: 'Prueba', maximumScore: 2 },
        section: { subjectCode: 'PR', subjectName: 'Prueba', termPeriod: '1-2026', designation: 'A' },
        student: { name: 'Prueba', email: 'prueba@example.invalid' },
        reference: referenceEntries, transcription, observations: [], estimatedScore: null, issues: [],
      },
    }),
    finalizeComparison,
    pendingPages: vi.fn(),
    saveCheckpoint: vi.fn(),
    finalizeReport: vi.fn(),
  };
  const compare = vi.fn<BookletComparator['compare']>().mockResolvedValue({
    model: 'test-comparator', observations: [], verdicts: [],
  });
  const pipeline = new BookletPipelineService(
    {} as ConstructorParameters<typeof BookletPipelineService>[0],
    repository,
    {} as ConstructorParameters<typeof BookletPipelineService>[2],
    { transcribe: vi.fn() },
    { compare },
    null,
    null,
  );

  expect(await pipeline.process(lease, () => leaseLost)).toBe(status);
  expect(compare).toHaveBeenCalledExactlyOnceWith({ referenceEntries, transcription, completePages: true });
  if (leaseLost) {
    expect(finalizeComparison).not.toHaveBeenCalled();
  } else {
    expect(finalizeComparison).toHaveBeenCalledExactlyOnceWith(
      lease, input.referenceId,
      expect.objectContaining({ assessment: expect.objectContaining({
        referenciaVersion: input.referenceId, cuadernilloVersion: 3,
      }) }),
      false, expect.any(String),
    );
  }
});
