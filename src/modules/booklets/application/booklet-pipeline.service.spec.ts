import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ObjectStoragePort } from '../../../storage/object-storage.port.js';
import type { ReportPdfGeneratorPort } from '../../reports/application/ports/report-pdf-generator.port.js';
import { BookletPipelineService } from './booklet-pipeline.service.js';
import type { BookletComparator, BookletTranscriber } from '../../verification-harness/application/ports/verification.port.js';
import type {
  BookletPipelineRepository,
  BookletReportStorage,
} from './ports/booklet-pipeline.port.js';
import type {
  BookletsRepositoryPort,
  ClaimedBookletJob,
} from './ports/booklets-repository.port.js';

function createBaseLease(
  stage: ClaimedBookletJob['stage'],
): ClaimedBookletJob {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    bookletId: '22222222-2222-4222-8222-222222222222',
    examId: '33333333-3333-4333-8333-333333333333',
    version: 1,
    attempts: 1,
    maxAttempts: 3,
    leaseToken: 'lease-token-1',
    stage,
    pages: [
      {
        number: 1,
        mimeType: 'image/png',
        storageKey: 'cuadernillos/page-1.png',
      },
      {
        number: 2,
        mimeType: 'image/jpeg',
        storageKey: 'cuadernillos/page-2.jpg',
      },
    ],
  };
}

describe('BookletPipelineService stage execution, lease loss, and uncertain readings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildSut(overrides?: {
    withPdf?: boolean;
    pendingPages?: BookletPipelineRepository['pendingPages'];
    getObjectBytes?: ObjectStoragePort['getObjectBytes'];
    transcribe?: BookletTranscriber['transcribe'];
    storeTemporaryReport?: BookletReportStorage['storeTemporaryReport'];
  }) {
    const finalizeBookletTranscriptionMock = vi.fn<
      BookletsRepositoryPort['finalizeBookletTranscription']
    >().mockResolvedValue(true);
    const markBookletJobForReviewMock = vi.fn<
      BookletsRepositoryPort['markBookletJobForReview']
    >().mockResolvedValue(true);
    const pendingPagesMock =
      overrides?.pendingPages ??
      vi.fn<BookletPipelineRepository['pendingPages']>().mockResolvedValue([1, 2]);
    const saveCheckpointMock = vi.fn<
      BookletPipelineRepository['saveCheckpoint']
    >().mockResolvedValue(true);
    const finalizeComparisonMock = vi.fn<
      BookletPipelineRepository['finalizeComparison']
    >().mockResolvedValue(true);
    const finalizeReportMock = vi.fn<
      BookletPipelineRepository['finalizeReport']
    >().mockResolvedValue(true);
    const getObjectBytesMock =
      overrides?.getObjectBytes ??
      vi.fn<ObjectStoragePort['getObjectBytes']>().mockResolvedValue(
        Buffer.from([1, 2, 3]),
      );
    const transcribeMock =
      overrides?.transcribe ??
      vi.fn<BookletTranscriber['transcribe']>().mockResolvedValue({
        model: 'gemini-4-hydrogen',
        steps: [{ ejercicio: '1', latex: 'x = 4', lectura: 'LEGIBLE' }],
      });
    const storeTemporaryReportMock =
      overrides?.storeTemporaryReport ??
      vi
        .fn<BookletReportStorage['storeTemporaryReport']>()
        .mockResolvedValue('66666666-6666-4666-8666-666666666666');

    const jobs = {
      requireCurrentTerm: vi.fn().mockResolvedValue(undefined),
      finalizeBookletTranscription: finalizeBookletTranscriptionMock,
      markBookletJobForReview: markBookletJobForReviewMock,
    } as unknown as BookletsRepositoryPort;

    const repository = {
      pendingPages: pendingPagesMock,
      saveCheckpoint: saveCheckpointMock,
      getInput: vi.fn().mockResolvedValue({
        referenceId: '44444444-4444-4444-8444-444444444444',
        completePages: true,
        rubric: [],
        referenceEntries: [
          {
            ejercicioId: '55555555-5555-4555-8555-555555555555',
            ejercicio: '1',
            claveEjercicio: '1',
            clavePadre: null,
            pasos: [{ numero: 1, latex: 'x = 4' }],
            criterioResultado: { resultadoEsperado: 'x = 4', puntajeMaximo: 10 },
          },
        ],
        report: {
          version: 1,
          exam: { title: 'Parcial 1', maximumScore: 10 },
          student: { name: 'Estudiante', email: 'est@ucb.edu.bo' },
          section: {
            designation: 'Paralelo 1',
            subjectCode: 'MAT-101',
            subjectName: 'Cálculo I',
            termPeriod: '1-2026',
          },
          elementName: 'Límites',
          completePages: true,
          estimatedScore: 10,
          reference: [],
          transcription: [
            { pagina: 1, paso: 1, ejercicio: '1', latex: 'x = 4', lectura: 'LEGIBLE' },
          ],
          observations: [],
          assessment: null,
          issues: [],
        },
      }),
      finalizeComparison: finalizeComparisonMock,
      finalizeReport: finalizeReportMock,
    } as unknown as BookletPipelineRepository;

    const objects = {
      getObjectBytes: getObjectBytesMock,
    } as unknown as ObjectStoragePort;

    const transcriber: BookletTranscriber = {
      transcribe: transcribeMock,
    };

    const comparator: BookletComparator = {
      compare: vi.fn().mockResolvedValue({
        model: 'gemini-4-hydrogen',
        observations: [],
        verdicts: [
          {
            ejercicioId: '55555555-5555-4555-8555-555555555555',
            estado: 'CORRECTO',
            motivo: 'Resultado correcto.',
            resultadoLeido: 'x = 4',
            evidencia: { pagina: 1, paso: 1, ejercicio: '1' },
          },
        ],
      }),
    };

    const withPdf = overrides?.withPdf ?? true;
    const pdf: ReportPdfGeneratorPort | null = withPdf
      ? {
          generate: vi.fn().mockResolvedValue({
            pdfBytes: Buffer.from('%PDF-1.7'),
            sizeBytes: 8,
            sha256: 'a'.repeat(64),
          }),
        }
      : null;

    const reportStorage: BookletReportStorage | null = withPdf
      ? {
          storeTemporaryReport: storeTemporaryReportMock,
        }
      : null;

    const service = new BookletPipelineService(
      jobs,
      repository,
      objects,
      transcriber,
      comparator,
      pdf,
      reportStorage,
    );

    return {
      service,
      finalizeBookletTranscriptionMock,
      markBookletJobForReviewMock,
      saveCheckpointMock,
      finalizeComparisonMock,
      finalizeReportMock,
      getObjectBytesMock,
    };
  }

  it('keeps two pages in flight, checkpoints out of order and waits for all before comparison', async () => {
    const lease = createBaseLease('TRANSCRIBIENDO');
    const pages = [...lease.pages, { ...lease.pages[0], number: 3, storageKey: 'third' }];
    type Read = Awaited<ReturnType<BookletTranscriber['transcribe']>>;
    const waits: ((result: Read) => void)[] = [];
    const sut = buildSut({
      pendingPages: async () => [1, 2, 3],
      transcribe: () => new Promise<Read>((resolve) => waits.push(resolve)),
    });
    const result: Read = { model: 'test', steps: [{ ejercicio: '1', latex: 'x=4', lectura: 'LEGIBLE' }] };
    const job = sut.service.process({ ...lease, pages }, () => false, 2);
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    expect(sut.getObjectBytesMock).toHaveBeenCalledTimes(2);
    waits[1](result);
    await vi.waitFor(() => expect(waits).toHaveLength(3));
    waits[2](result);
    await vi.waitFor(() => expect(sut.saveCheckpointMock).toHaveBeenCalledTimes(2));
    expect(sut.finalizeBookletTranscriptionMock).not.toHaveBeenCalled();
    waits[0](result);
    await expect(job).resolves.toBe('CONSOLIDADO');
    expect(sut.saveCheckpointMock.mock.calls.map((call) => call[1])).toEqual([2, 3, 1]);
    expect(sut.finalizeBookletTranscriptionMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the other in-flight page on failure without starting a third', async () => {
    const lease = createBaseLease('TRANSCRIBIENDO');
    const pages = [...lease.pages, { ...lease.pages[0], number: 3, storageKey: 'third' }];
    const transcribe = vi.fn<BookletTranscriber['transcribe']>()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ model: 'test', steps: [{ ejercicio: '1', latex: 'x=4', lectura: 'LEGIBLE' }] });
    const sut = buildSut({ pendingPages: async () => [1, 2, 3], transcribe });
    await expect(sut.service.process({ ...lease, pages }, () => false, 2)).rejects.toThrow('unavailable');
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(sut.saveCheckpointMock.mock.calls.map((call) => call[1])).toEqual([2]);
    expect(sut.finalizeBookletTranscriptionMock).not.toHaveBeenCalled();
  });

  it('reports enabled only when both PDF generator and report storage are provided', () => {
    expect(buildSut({ withPdf: true }).service.enabled).toBe(true);
    expect(buildSut({ withPdf: false }).service.enabled).toBe(false);
  });

  it('skips already-checkpointed pages and consolidates transcription when legible steps exist', async () => {
    const {
      service,
      saveCheckpointMock,
      getObjectBytesMock,
      finalizeBookletTranscriptionMock,
    } = buildSut({
      pendingPages: vi.fn().mockResolvedValue([2]),
    });

    const outcome = await service.process(
      createBaseLease('TRANSCRIBIENDO'),
      () => false,
    );

    expect(outcome).toBe('CONSOLIDADO');
    expect(getObjectBytesMock).toHaveBeenCalledTimes(1);
    expect(getObjectBytesMock).toHaveBeenCalledWith('cuadernillos/page-2.jpg');
    expect(saveCheckpointMock).toHaveBeenCalledTimes(1);
    expect(finalizeBookletTranscriptionMock).toHaveBeenCalledTimes(1);
  });

  it('allows unreadable pages to continue to manual review after the reference and rubric are available', async () => {
    const {
      service,
      markBookletJobForReviewMock,
      finalizeBookletTranscriptionMock,
    } = buildSut({
      transcribe: vi.fn().mockResolvedValue({
        model: 'gemini-4-hydrogen',
        steps: [{ ejercicio: '1', latex: null, lectura: 'DUDOSA' }],
      }),
      pendingPages: vi.fn().mockResolvedValue([1]),
    });

    const outcome = await service.process(
      createBaseLease('TRANSCRIBIENDO'),
      () => false,
    );

    expect(outcome).toBe('CONSOLIDADO');
    expect(markBookletJobForReviewMock).not.toHaveBeenCalled();
    expect(finalizeBookletTranscriptionMock).toHaveBeenCalledWith(expect.objectContaining({continuePipeline:true}));
  });

  it('discards work immediately when lease is lost during transcription, comparison, or PDF generation', async () => {
    let leaseLost = false;
    const transcribeSut = buildSut({
      getObjectBytes: vi.fn().mockImplementation(async () => {
        leaseLost = true;
        return Buffer.from([1]);
      }),
    });
    expect(
      await transcribeSut.service.process(
        createBaseLease('TRANSCRIBIENDO'),
        () => leaseLost,
      ),
    ).toBe('DESCARTADO');
    expect(transcribeSut.saveCheckpointMock).not.toHaveBeenCalled();

    const compareSut = buildSut();
    expect(
      await compareSut.service.process(
        createBaseLease('COMPARANDO'),
        () => true,
      ),
    ).toBe('DESCARTADO');
    expect(compareSut.finalizeComparisonMock).not.toHaveBeenCalled();

    let pdfLeaseLost = false;
    const pdfSut = buildSut({
      storeTemporaryReport: vi.fn().mockImplementation(async () => {
        pdfLeaseLost = true;
        return '77777777-7777-4777-8777-777777777777';
      }),
    });
    expect(
      await pdfSut.service.process(
        createBaseLease('GENERANDO_PDF'),
        () => pdfLeaseLost,
      ),
    ).toBe('DESCARTADO');
    expect(pdfSut.finalizeReportMock).not.toHaveBeenCalled();
  });
});
