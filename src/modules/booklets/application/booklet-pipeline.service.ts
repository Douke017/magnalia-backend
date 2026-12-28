import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ArtifactCache } from '../../../storage/artifact-cache.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import { serializePageTranscriptionYaml } from '../../../storage/yaml-document.js';
import {
  REPORT_PDF_GENERATOR_PORT,
  type ReportPdfGeneratorPort,
} from '../../reports/application/ports/report-pdf-generator.port.js';
import { orderTranscribedStepsForHarness } from '../domain/harness-step-ordering.js';
import type { TranscribedStep } from './types/booklets.types.js';
import { compareBookletResults } from './compare-booklet-results.js';
import { validatePage } from './pipeline-validation.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_PIPELINE_REPOSITORY,
  BOOKLET_REPORT_STORAGE,
  BOOKLET_TRANSCRIBER,
  type BookletComparator,
  type BookletPipelineRepository,
  type BookletReportStorage,
  type BookletTranscriber,
} from './ports/booklet-pipeline.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
  type ClaimedBookletJob,
} from './ports/booklets-repository.port.js';

type StageResult = 'CONSOLIDADO' | 'DESCARTADO';

const TRANSCRIPTION_RESERVATION_TTL_MS = 120_000;

function toPlainTranscribedSteps(
  steps: ReturnType<typeof orderTranscribedStepsForHarness>,
): TranscribedStep[] {
  return steps.map(
    ({ ejercicio, pagina, paso, latex, lectura, marcaCierre }) => ({
      ejercicio,
      pagina,
      paso,
      latex,
      lectura,
      ...(marcaCierre !== undefined ? { marcaCierre } : {}),
    }),
  );
}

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
    @Optional() private readonly artifactCache?: ArtifactCache,
  ) {}

  get enabled(): boolean {
    return this.pdf !== null && this.reportStorage !== null;
  }

  async process(
    lease: ClaimedBookletJob,
    lostLease: () => boolean,
    concurrency = 1,
  ): Promise<StageResult> {
    switch (lease.stage) {
      case 'TRANSCRIBIENDO':
        return this.transcribe(lease, lostLease, concurrency);
      case 'COMPARANDO': {
        const { referenceId, completePages, referenceEntries, rubric, report } =
          await this.repository.getInput(lease.bookletId);
        if (!rubric) {
          throw new Error('No hay una rúbrica confirmada para la comparación.');
        }
        const orderedTranscription = toPlainTranscribedSteps(
          orderTranscribedStepsForHarness(
            report.transcription,
            referenceEntries,
          ),
        );
        const {
          exam: { maximumScore },
        } = report;
        const result = await compareBookletResults(this.comparator, {
          referenceEntries,
          ...(rubric?.length ? { rubric } : {}),
          transcription: orderedTranscription,
          completePages,
          referenceId,
          version: report.version,
          maximumScore,
        });
        return !lostLease() &&
          (await this.repository.finalizeComparison(
            lease,
            referenceId,
            result,
            result.observations.some((o) => o.categoria === 'DUDA_DE_LECTURA'),
            new Date().toISOString(),
          ))
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
      case 'GENERANDO_PDF': {
        const { report } = await this.repository.getInput(lease.bookletId);
        const result = await this.pdf!.generate(report);
        if (lostLease()) return 'DESCARTADO';
        const objectId = await this.reportStorage!.storeTemporaryReport(
          lease.bookletId,
          result,
        );
        return !lostLease() &&
          (await this.repository.finalizeReport(
            lease,
            objectId,
            report.issues.length > 0,
            new Date().toISOString(),
          ))
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
    }
  }

  private async transcribePage(
    lease: ClaimedBookletJob,
    page: ClaimedBookletJob['pages'][number],
    lostLease: () => boolean,
    stop: () => boolean,
  ): Promise<boolean> {
    const bytes = await this.objects.getObjectBytes(page.storageKey);
    if (stop()) return false;
    await this.jobs.requireCurrentTerm({ examId: lease.examId });
    if (stop()) return false;
    const reading = validatePage(
      await this.transcriber.transcribe({
        bytes,
        mimeType: page.mimeType,
      }),
    );
    if (lostLease()) return false;

    let transcriptionObjectId: string | undefined;
    if (this.artifactCache && this.repository.reservePageTranscriptionObject) {
      const yamlContent = serializePageTranscriptionYaml({
        model: reading.model,
        pageNumber: page.number,
        steps: reading.steps,
      });
      const encoded = Buffer.from(yamlContent, 'utf8');
      const sha256 = createHash('sha256').update(encoded).digest('hex');
      const objectId = randomUUID();
      const storageKey = `cuadernillos/${lease.bookletId}/transcripciones/pagina-${page.number}-${objectId}.yaml`;
      const reserveNowMs = Date.now();
      await this.repository.reservePageTranscriptionObject({
        objectId,
        storageKey,
        sizeBytes: encoded.byteLength,
        sha256,
        nowIso: new Date(reserveNowMs).toISOString(),
        expiresAtIso: new Date(
          reserveNowMs + TRANSCRIPTION_RESERVATION_TTL_MS,
        ).toISOString(),
      });
      await this.artifactCache.putTextArtifact({
        key: storageKey,
        text: yamlContent,
        contentType: 'application/yaml',
      });
      transcriptionObjectId = objectId;
    }

    if (
      lostLease() ||
      !(await this.repository.saveCheckpoint(
        lease,
        page.number,
        reading,
        new Date().toISOString(),
        transcriptionObjectId,
      ))
    ) {
      return false;
    }
    return true;
  }

  private async transcribe(
    lease: ClaimedBookletJob,
    lostLease: () => boolean,
    concurrency: number,
  ): Promise<StageResult> {
    const pending = new Set(
      await this.repository.pendingPages(lease.bookletId),
    );
    const pages = lease.pages.filter((page) => pending.has(page.number));
    let discarded = false;
    let failure: { error: unknown } | undefined;
    const stop = () => discarded || failure !== undefined || lostLease();
    // Stop issuing requests on failure, but retain successful reads already in flight.
    const consume = async () => {
      while (!stop()) {
        const page = pages.shift();
        if (!page) return;
        try {
          if (!(await this.transcribePage(lease, page, lostLease, stop))) {
            discarded = true;
          }
        } catch (error) {
          failure ??= { error };
        }
      }
    };
    const slots = Math.min(concurrency, pages.length);
    await Promise.all(Array.from({ length: slots }, consume));
    if (failure) throw failure.error;
    if (discarded) return 'DESCARTADO';
    if (lostLease()) return 'DESCARTADO';
    const nowIso = new Date().toISOString();
    return (await this.jobs.finalizeBookletTranscription({
      ...lease,
      nowIso,
      continuePipeline: true,
    }))
      ? 'CONSOLIDADO'
      : 'DESCARTADO';
  }
}
