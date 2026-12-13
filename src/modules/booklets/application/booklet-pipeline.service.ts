import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import {
  REPORT_PDF_GENERATOR_PORT,
  type ReportPdfGeneratorPort,
} from '../../reports/application/ports/report-pdf-generator.port.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_REPORT_STORAGE,
  BOOKLET_PIPELINE_REPOSITORY,
  BOOKLET_TRANSCRIBER,
  type BookletReportStorage,
  type BookletComparator,
  type BookletPipelineRepository,
  type BookletTranscriber,
} from './ports/booklet-pipeline.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
  type ClaimedBookletJob,
} from './ports/booklets-repository.port.js';
import {
  uncertainReadingObservations,
  validatePage,
} from './pipeline-validation.js';
import { compareBookletSteps, numberExerciseSteps } from './booklet-step-identity.js';
import { assessBookletResults } from './result-assessment.js';

type StageResult = 'CONSOLIDADO' | 'DESCARTADO' | 'REQUIERE_REVISION';

@Injectable()
export class BookletPipelineService {
  constructor(
    @Inject(BOOKLETS_REPOSITORY_PORT)
    private readonly jobs: BookletsRepositoryPort,
    @Inject(BOOKLET_PIPELINE_REPOSITORY)
    private readonly repository: BookletPipelineRepository,
    @Inject(OBJECT_STORAGE_PORT) private readonly objects: ObjectStoragePort,
    @Inject(BOOKLET_TRANSCRIBER)
    private readonly transcriber: BookletTranscriber,
    @Inject(BOOKLET_COMPARATOR)
    private readonly comparator: BookletComparator,
    @Inject(REPORT_PDF_GENERATOR_PORT)
    private readonly pdf: ReportPdfGeneratorPort | null,
    @Inject(BOOKLET_REPORT_STORAGE)
    private readonly reportStorage: BookletReportStorage | null,
  ) {}

  get enabled(): boolean {
    return this.pdf !== null && this.reportStorage !== null;
  }

  async process(
    lease: ClaimedBookletJob,
    lostLease: () => boolean,
  ): Promise<StageResult> {
    switch (lease.stage) {
      case 'TRANSCRIBIENDO':
        return this.transcribe(lease, lostLease);
      case 'COMPARANDO': {
        const { referenceId, completePages, referenceEntries, report } = this.repository.getInput(
          lease.bookletId,
        );
        const {
          transcription,
          reference,
          exam: { maximumScore },
        } = report;
        const comparison = await compareBookletSteps(this.comparator, { reference, transcription });
        const { assessment, total } = assessBookletResults({
          reference: referenceEntries, transcription, referenceId, version: report.version, maximum: maximumScore, completePages,
        });
        const verifiedClosings = assessment.items.flatMap(({ estado, evidencia, ejercicio }) =>
          estado === 'CORRECTO' && evidencia
            ? [{ ejercicio: evidencia.ejercicio ?? ejercicio, pagina: evidencia.pagina, paso: evidencia.paso }]
            : []);
        const observations = comparison.observations.filter((observation) =>
          observation.categoria !== 'PROCEDIMIENTO_POR_REVISAR' ||
          !verifiedClosings.some(({ ejercicio, pagina, paso }) =>
            observation.ejercicio === ejercicio && observation.pagina === pagina && observation.paso === paso));
        const result = { ...comparison, observations, assessment, estimatedScore: total };
        return !lostLease() &&
          this.repository.finalizeComparison(
            lease,
            referenceId,
            result,
            result.observations.some(
              (o) => o.categoria === 'DUDA_DE_LECTURA',
            ),
            new Date().toISOString(),
          )
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
      case 'GENERANDO_PDF': {
        const { report } = this.repository.getInput(lease.bookletId);
        const result = await this.pdf!.generate(report);
        if (lostLease()) return 'DESCARTADO';
        const objectId = await this.reportStorage!.storeTemporaryReport(
          lease.bookletId,
          result,
        );
        return !lostLease() &&
          this.repository.finalizeReport(
            lease,
            objectId,
            report.issues.length > 0,
            new Date().toISOString(),
          )
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
    }
  }

  private async transcribe(
    lease: ClaimedBookletJob,
    lostLease: () => boolean,
  ): Promise<StageResult> {
    const pending = new Set(
      this.repository.pendingPages(lease.bookletId),
    );
    for (const page of lease.pages) {
      if (!pending.has(page.number)) continue;
      if (lostLease()) return 'DESCARTADO';
      const bytes = await this.objects.getObjectBytes(
        page.storageKey,
      );
      if (lostLease()) return 'DESCARTADO';
      const reading = validatePage(
        await this.transcriber.transcribe({
          bytes,
          mimeType: page.mimeType,
        }),
      );
      if (
        lostLease() ||
        !this.repository.saveCheckpoint(
          lease,
          page.number,
          reading,
          new Date().toISOString(),
        )
      ) {
        return 'DESCARTADO';
      }
    }

    if (lostLease()) return 'DESCARTADO';
    const transcription = numberExerciseSteps(this.repository.getTranscription(lease.bookletId));
    const nowIso = new Date().toISOString();
    if (!transcription.some((step) => step.lectura === 'LEGIBLE')) {
      return this.jobs.markBookletJobForReview({
        ...lease,
        nowIso,
        codigo: 'LECTURA_DUDOSA',
        mensaje:
          'El cuadernillo no contiene pasos que se puedan leer con certeza.',
        reintentable: false,
        transcripcion: transcription,
        observaciones: uncertainReadingObservations(transcription),
      })
        ? 'REQUIERE_REVISION'
        : 'DESCARTADO';
    }
    return this.jobs.finalizeBookletTranscription({
      ...lease,
      transcripcion: transcription,
      nowIso,
      continuePipeline: true,
    })
      ? 'CONSOLIDADO'
      : 'DESCARTADO';
  }
}
