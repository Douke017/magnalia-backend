import type { BookletComparator } from '../../verification-harness/application/ports/verification.port.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import { BookletPipelineService } from './booklet-pipeline.service.js';
import type { BookletPipelineRepository } from './ports/booklet-pipeline.port.js';
import type { ClaimedBookletJob } from './ports/booklets-repository.port.js';
import type { TranscribedStep } from './types/booklets.types.js';

const referenceEntries: ReferenceEntry[] = [
  {
    ejercicioId: 'exercise-3a',
    ejercicio: '3a',
    claveEjercicio: '3a',
    clavePadre: '3',
    pasos: [{ numero: 1, latex: 'x=2' }],
    criterioResultado: { resultadoEsperado: 'x=2', puntajeMaximo: 2 },
  },
];
const transcription: TranscribedStep[] = [
  { ejercicio: '3 (a)', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
];
const generalRubric = [
  { nombre: 'Planteamiento', descripcion: 'Desarrolla el procedimiento.' },
];
const input = {
  referenceId: 'reference-version',
  referenceEntries,
  transcription,
  version: 3,
  maximumScore: 2,
  completePages: true,
};

it.each([
  { loseLeaseDuringCompare: false, status: 'CONSOLIDADO' },
  { loseLeaseDuringCompare: true, status: 'DESCARTADO' },
])(
  'persists the pinned comparison only when the worker still holds the lease ($status)',
  async ({ loseLeaseDuringCompare, status }) => {
    let leaseLost = false;
    const lease: ClaimedBookletJob = {
      jobId: 'job',
      bookletId: 'booklet',
      examId: 'exam',
      leaseToken: 'lease',
      stage: 'COMPARANDO',
      version: 3,
      pages: [],
      attempts: 1,
      maxAttempts: 3,
    };
    const finalizeComparison = vi
      .fn<BookletPipelineRepository['finalizeComparison']>()
      .mockResolvedValue(true);
    const repository: BookletPipelineRepository = {
      getReportInput: vi.fn(),
      getInput: async () => ({
        referenceId: input.referenceId,
        referenceEntries,
        completePages: true,
        rubric: generalRubric,
        report: {
          bookletId: lease.bookletId,
          version: 3,
          exam: { title: 'Prueba', maximumScore: 2 },
          section: {
            subjectCode: 'PR',
            subjectName: 'Prueba',
            termPeriod: '1-2026',
            designation: 'A',
          },
          student: { name: 'Prueba', email: 'prueba@example.invalid' },
          reference: referenceEntries,
          transcription,
          observations: [],
          estimatedScore: null,
          issues: [],
        },
      }),
      finalizeComparison,
      pendingPages: vi.fn(),
      saveCheckpoint: vi.fn(),
      finalizeReport: vi.fn(),
    };
    const compare = vi
      .fn<BookletComparator['compare']>()
      .mockImplementation(async () => {
        if (loseLeaseDuringCompare) {
          leaseLost = true;
        }
        return {
          model: 'test-comparator',
          observations: [],
          verdicts: [],
        };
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
    expect(compare).toHaveBeenCalledExactlyOnceWith({
      subject: { codigo: 'PR', nombre: 'Prueba' },
      rubric: generalRubric,
      referenceEntries,
      transcription,
      completePages: true,
    });
    if (loseLeaseDuringCompare) {
      expect(finalizeComparison).not.toHaveBeenCalled();
    } else {
      expect(finalizeComparison).toHaveBeenCalledExactlyOnceWith(
        lease,
        input.referenceId,
        expect.objectContaining({
          assessment: expect.objectContaining({
            referenciaVersion: input.referenceId,
            cuadernilloVersion: 3,
          }),
        }),
        false,
        expect.any(String),
      );
    }
  },
);
