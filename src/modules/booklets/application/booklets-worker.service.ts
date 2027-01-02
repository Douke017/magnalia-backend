import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { processingFailure } from '../../../common/processing-failure.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  ObjectStorageUnavailableError,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import { ReportCompilationError } from '../../reports/application/ports/report-pdf-generator.port.js';
import { BookletPipelineService } from './booklet-pipeline.service.js';
import { InvalidBookletResultError } from '../../verification-harness/application/ports/verification.port.js';
import {
  BOOKLET_STAGE_EXECUTOR_PORT,
  type BookletStageExecutorPort,
  type ExecutorPage,
} from './ports/booklet-stage-executor.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
} from './ports/booklets-repository.port.js';

export type BookletJobOutcome =
  | { readonly processed: false }
  | {
      readonly processed: true;
      readonly jobId: string;
      readonly bookletId: string;
      readonly finalStatus:
        'CONSOLIDADO' | 'REQUIERE_REVISION' | 'FALLIDO' | 'DESCARTADO';
    };

function sanitizeMessage(raw: string, fallback: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) {
    return fallback;
  }
  return clean.slice(0, 240);
}

@Injectable()
export class BookletsWorkerService {
  constructor(
    @Inject(BOOKLETS_REPOSITORY_PORT)
    private readonly repository: BookletsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
    @Optional()
    @Inject(BOOKLET_STAGE_EXECUTOR_PORT)
    private readonly executor: BookletStageExecutorPort | null = null,
    @Optional() private readonly pipeline?: BookletPipelineService,
  ) {}

  async processNextJob(now: Date = new Date()): Promise<BookletJobOutcome> {
    const usePipeline = !this.executor && this.pipeline?.enabled === true;
    if (!this.executor && !usePipeline) {
      return { processed: false };
    }

    const claimed = await this.repository.claimNextBookletJob(
      now.toISOString(),
      this.config.workerLeaseSeconds,
      usePipeline,
    );
    if (!claimed) {
      return { processed: false };
    }

    const heartbeatIntervalMs = Math.max(
      1_000,
      Math.floor((this.config.workerLeaseSeconds * 1000) / 3),
    );
    const leaseAbortController = new AbortController();
    let leaseLost = false;
    let renewingLease = false;
    const heartbeatTimer = setInterval(async () => {
      if (renewingLease) return;
      renewingLease = true;
      try {
        const renewed = await this.repository.renewBookletJobLease(
          claimed.jobId,
          claimed.leaseToken,
          this.config.workerLeaseSeconds,
          new Date().toISOString(),
        );
        if (!renewed) {
          leaseLost = true;
          leaseAbortController.abort();
          clearInterval(heartbeatTimer);
        }
      } catch {
        // Retry on the next heartbeat if the database is temporarily unavailable.
      } finally {
        renewingLease = false;
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();

    try {
      if (claimed.stage !== 'GENERANDO_PDF') {
        await this.repository.requireCurrentTerm({ examId: claimed.examId });
      }
      if (usePipeline) {
        const finalStatus = await this.pipeline!.process(
          claimed,
          () => leaseLost,
          this.config.transcriptionConcurrency,
          leaseAbortController.signal,
        );
        return {
          processed: true,
          jobId: claimed.jobId,
          bookletId: claimed.bookletId,
          finalStatus,
        };
      }
      const uploadedPages: ExecutorPage[] = [];
      for (const page of claimed.pages) {
        const bytes = await this.objectStorage.getObjectBytes(page.storageKey);
        uploadedPages.push({
          number: page.number,
          mimeType: page.mimeType,
          bytes,
        });
      }

      const stageResult = await this.executor!.executeStage({
        version: claimed.version,
        pages: uploadedPages,
      });

      if (leaseLost) {
        return {
          processed: true,
          jobId: claimed.jobId,
          bookletId: claimed.bookletId,
          finalStatus: 'DESCARTADO',
        };
      }

      const finishIso = new Date().toISOString();

      if (stageResult.result === 'transcription_ready') {
        const applied = await this.repository.finalizeBookletTranscription({
          jobId: claimed.jobId,
          leaseToken: claimed.leaseToken,
          bookletId: claimed.bookletId,
          examId: claimed.examId,
          nowIso: finishIso,
        });
        return {
          processed: true,
          jobId: claimed.jobId,
          bookletId: claimed.bookletId,
          finalStatus: applied ? 'CONSOLIDADO' : 'DESCARTADO',
        };
      }

      if (stageResult.result === 'REQUIERE_REVISION') {
        const applied = await this.repository.markBookletJobForReview({
          jobId: claimed.jobId,
          leaseToken: claimed.leaseToken,
          bookletId: claimed.bookletId,
          codigo: stageResult.code,
          mensaje: sanitizeMessage(
            stageResult.message,
            'La resolución requiere revisión docente.',
          ),
          reintentable: stageResult.retryable === true,
          observaciones: stageResult.observations,
          nowIso: finishIso,
        });
        return {
          processed: true,
          jobId: claimed.jobId,
          bookletId: claimed.bookletId,
          finalStatus: applied ? 'REQUIERE_REVISION' : 'DESCARTADO',
        };
      }

      const applied = await this.repository.markBookletJobFailed({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        bookletId: claimed.bookletId,
        codigo: stageResult.code ?? 'DEPENDENCIA_TEMPORAL',
        mensaje: sanitizeMessage(
          stageResult.message,
          'Fallo temporal al procesar la resolución.',
        ),
        attempts: claimed.attempts,
        maxAttempts: claimed.maxAttempts,
        nowIso: finishIso,
      });

      return {
        processed: true,
        jobId: claimed.jobId,
        bookletId: claimed.bookletId,
        finalStatus: applied ? 'FALLIDO' : 'DESCARTADO',
      };
    } catch (error) {
      if (leaseLost) {
        return {
          processed: true,
          jobId: claimed.jobId,
          bookletId: claimed.bookletId,
          finalStatus: 'DESCARTADO',
        };
      }

      const failure =
        error instanceof ReportCompilationError
          ? {
              codigo: 'COMPILACION_FALLIDA' as const,
              mensaje: 'No se pudo compilar el informe de revisión docente.',
            }
          : error instanceof InvalidBookletResultError
            ? {
                codigo: 'RESULTADO_INVALIDO' as const,
                mensaje: 'El resultado de la etapa no tiene un formato válido.',
              }
            : error instanceof ObjectNotFoundError ||
                error instanceof ObjectStorageUnavailableError
              ? {
                  codigo: 'DEPENDENCIA_TEMPORAL' as const,
                  mensaje:
                    'No fue posible leer o guardar los archivos de la resolución.',
                }
              : processingFailure(error);

      SafeLogger.warn({
        operation: 'worker.booklet',
        event: 'processing_failed',
        reason: claimed.stage,
        code: failure.codigo,
      });
      const applied = await this.repository.markBookletJobFailed({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        bookletId: claimed.bookletId,
        ...failure,
        attempts: claimed.attempts,
        maxAttempts: claimed.maxAttempts,
        nowIso: new Date().toISOString(),
      });

      return {
        processed: true,
        jobId: claimed.jobId,
        bookletId: claimed.bookletId,
        finalStatus: applied ? 'FALLIDO' : 'DESCARTADO',
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }
}
