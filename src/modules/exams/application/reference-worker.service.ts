import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  processingFailure,
  ModelProviderError,
} from '../../../common/processing-failure.js';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  ArtifactCache,
  prepareUtf8Artifact,
} from '../../../storage/artifact-cache.js';
import { serializeExerciseSolutionMarkdown } from '../../../storage/markdown-solution.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import { identifyReferenceExercise } from '../domain/reference-exercises.js';
import {
  EXAMS_REPOSITORY_PORT,
  type ExamsRepositoryPort,
  type PreparedSolvedExerciseRecord,
  type RegisterPendingObjectInput,
} from './ports/exams-repository.port.js';
import {
  InvalidReferenceResultError,
  REFERENCE_SOLVER_PORT,
  ReferenceProviderUnavailableError,
  type ReferenceSolverPort,
} from './ports/reference-solver.port.js';
import { sanitizeIssueMessage } from './reference-validation.js';
import { normalizeStoredResultCriterion } from './result-criterion-parser.js';

export type ProcessReferenceJobResult =
  | { readonly processed: false }
  | {
      readonly processed: true;
      readonly jobId: string;
      readonly examId: string;
      readonly finalStatus:
        'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA' | 'DESCARTADO';
    };

@Injectable()
export class ReferenceWorkerService {
  constructor(
    @Inject(EXAMS_REPOSITORY_PORT)
    private readonly repository: ExamsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    private readonly artifactCache: ArtifactCache,
    @Inject(REFERENCE_SOLVER_PORT)
    private readonly solver: ReferenceSolverPort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async processNextJob(
    now: Date = new Date(),
  ): Promise<ProcessReferenceJobResult> {
    const claimed = await this.repository.claimNextReferenceJob(
      now.toISOString(),
      this.config.workerLeaseSeconds,
    );
    if (!claimed) {
      return { processed: false };
    }

    let leaseLost = false;
    const heartbeatIntervalMs = Math.max(
      1000,
      Math.floor((this.config.workerLeaseSeconds * 1000) / 3),
    );
    let renewingLease = false;
    const heartbeatTimer = setInterval(async () => {
      if (renewingLease) return;
      renewingLease = true;
      try {
        const renewed = await this.repository.renewJobLease(
          claimed.jobId,
          claimed.leaseToken,
          this.config.workerLeaseSeconds,
          new Date().toISOString(),
        );
        if (!renewed) {
          leaseLost = true;
          clearInterval(heartbeatTimer);
        }
      } catch {
        // Retry on the next heartbeat if the database is temporarily unavailable.
      } finally {
        renewingLease = false;
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();

    const createdSolutionObjectIds: string[] = [];

    try {
      await this.repository.requireCurrentTerm({ examId: claimed.examId });
      const bytes = await this.objectStorage.getObjectBytes(claimed.storageKey);

      const solved = await this.solver.solveStatement({
        bytes,
        mimeType: claimed.mimeType,
        maximumScore: claimed.maximumScore,
        ...(claimed.subject ? { subject: claimed.subject } : {}),
        ...(claimed.competencyElement
          ? { competencyElement: claimed.competencyElement }
          : {}),
      });

      if (leaseLost) {
        return {
          processed: true,
          jobId: claimed.jobId,
          examId: claimed.examId,
          finalStatus: 'DESCARTADO',
        };
      }

      if (solved.status === 'INCOMPLETA') {
        const applied = await this.repository.markReferenceJobIncomplete({
          jobId: claimed.jobId,
          leaseToken: claimed.leaseToken,
          examId: claimed.examId,
          mensaje: sanitizeIssueMessage(
            solved.message,
            'El enunciado resulta incompleto o ilegible y requiere revision docente.',
          ),
          nowIso: new Date().toISOString(),
        });
        return {
          processed: true,
          jobId: claimed.jobId,
          examId: claimed.examId,
          finalStatus: applied ? 'REQUIERE_REVISION' : 'DESCARTADO',
        };
      }

      const nowIso = new Date().toISOString();
      const pendingObjects: RegisterPendingObjectInput[] = [];
      const uploads: Array<{
        readonly key: string;
        readonly markdown: string;
      }> = [];
      const preparedExercises: PreparedSolvedExerciseRecord[] = [];
      const seenKeys = new Set<string>();

      for (let index = 0; index < solved.exercises.length; index += 1) {
        const exercise = solved.exercises[index]!;
        const { key } = identifyReferenceExercise(exercise.ejercicio);
        const uniqueKey = seenKeys.has(key) ? `${key}#${index + 1}` : key;
        seenKeys.add(uniqueKey);

        const ejercicioId = randomUUID();
        const solucionObjectId = randomUUID();
        const storageKey = `soluciones/${claimed.examId}/${ejercicioId}/${solucionObjectId}.md`;
        const markdown = serializeExerciseSolutionMarkdown({
          exerciseLabel: exercise.ejercicio,
          exerciseKey: uniqueKey,
          ...(claimed.subject
            ? {
                subjectCode: claimed.subject.code,
                subjectName: claimed.subject.name,
              }
            : {}),
          ...(claimed.competencyElement
            ? { competencyElement: claimed.competencyElement }
            : {}),
          ...(exercise.enunciado ? { statementLatex: exercise.enunciado } : {}),
          steps: exercise.pasos,
        });
        const artifact = prepareUtf8Artifact(markdown);
        const normalizedCriterion = normalizeStoredResultCriterion(
          exercise.criterioResultado,
        );

        createdSolutionObjectIds.push(solucionObjectId);
        pendingObjects.push({
          id: solucionObjectId,
          purpose: 'SOLUCION_EJERCICIO',
          storageKey,
          mimeType: 'text/markdown',
          sizeBytes: artifact.sizeBytes,
          sha256: artifact.sha256,
          createdAt: nowIso,
        });
        uploads.push({ key: storageKey, markdown });
        preparedExercises.push({
          ejercicioId,
          orden: index + 1,
          claveEjercicio: uniqueKey,
          etiquetaEjercicio: exercise.ejercicio,
          enunciadoLatex: exercise.enunciado ?? '',
          solucionObjectId,
          resultadoEsperado: normalizedCriterion?.resultadoEsperado ?? null,
          puntajeMaximo: normalizedCriterion?.puntajeMaximo ?? null,
        });
      }

      await this.repository.registerPendingObjectsBatch(pendingObjects);

      for (const upload of uploads) {
        if (leaseLost) {
          await this.cleanupPendingSolutionObjects(createdSolutionObjectIds);
          return {
            processed: true,
            jobId: claimed.jobId,
            examId: claimed.examId,
            finalStatus: 'DESCARTADO',
          };
        }
        await this.artifactCache.putTextArtifact({
          key: upload.key,
          contentType: 'text/markdown',
          text: upload.markdown,
        });
      }

      const applied = await this.repository.completeReferenceJob({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        examId: claimed.examId,
        itemId: claimed.itemId,
        referenceId: randomUUID(),
        modelo: solved.model.trim() || this.config.referenceSolverModel,
        ejercicios: preparedExercises,
        nowIso: new Date().toISOString(),
      });

      if (!applied) {
        await this.cleanupPendingSolutionObjects(createdSolutionObjectIds);
      }

      return {
        processed: true,
        jobId: claimed.jobId,
        examId: claimed.examId,
        finalStatus: applied ? 'LISTA' : 'DESCARTADO',
      };
    } catch (error) {
      await this.cleanupPendingSolutionObjects(createdSolutionObjectIds);

      if (leaseLost) {
        return {
          processed: true,
          jobId: claimed.jobId,
          examId: claimed.examId,
          finalStatus: 'DESCARTADO',
        };
      }

      if (error instanceof InvalidReferenceResultError) {
        const applied = await this.repository.markReferenceJobFailed({
          jobId: claimed.jobId,
          leaseToken: claimed.leaseToken,
          examId: claimed.examId,
          codigo: 'RESULTADO_INVALIDO',
          mensaje: sanitizeIssueMessage(
            error.message,
            'La salida del modelo no cumple la estructura esperada.',
          ),
          attempts: claimed.attempts,
          maxAttempts: claimed.maxAttempts,
          nowIso: new Date().toISOString(),
        });
        return {
          processed: true,
          jobId: claimed.jobId,
          examId: claimed.examId,
          finalStatus: applied ? 'FALLIDA' : 'DESCARTADO',
        };
      }

      const failure =
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
          ? {
              codigo: 'DEPENDENCIA_TEMPORAL' as const,
              mensaje:
                'No fue posible almacenar o leer los archivos de la referencia.',
            }
          : processingFailure(
              error instanceof ReferenceProviderUnavailableError
                ? new ModelProviderError(error)
                : error,
            );

      SafeLogger.warn({
        operation: 'worker.reference',
        event: 'processing_failed',
        reason: 'RESOLVER_REFERENCIA',
        code: failure.codigo,
      });
      const applied = await this.repository.markReferenceJobFailed({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        examId: claimed.examId,
        ...failure,
        attempts: claimed.attempts,
        maxAttempts: claimed.maxAttempts,
        nowIso: new Date().toISOString(),
      });

      return {
        processed: true,
        jobId: claimed.jobId,
        examId: claimed.examId,
        finalStatus: applied ? 'FALLIDA' : 'DESCARTADO',
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  private async cleanupPendingSolutionObjects(
    objectIds: readonly string[],
  ): Promise<void> {
    if (objectIds.length === 0) {
      return;
    }
    const nowIso = new Date().toISOString();
    for (const objectId of objectIds) {
      await this.repository
        .scheduleUnconfirmedObjectCleanup(objectId, nowIso)
        .catch(() => undefined);
    }
  }

  async reconcilePendingObjects(
    now: Date = new Date(),
    maxAgeSeconds: number = this.config.pendingObjectReconcileAgeSeconds,
    limit: number = 50,
  ): Promise<number> {
    const nowIso = now.toISOString();
    const cutoffIso = new Date(
      now.getTime() - maxAgeSeconds * 1000,
    ).toISOString();
    const claimed = await this.repository.claimPendingObjectsForCleanup(
      cutoffIso,
      nowIso,
      limit,
    );
    let cleaned = 0;

    for (const candidate of claimed) {
      try {
        await this.objectStorage.deleteObject(candidate.storageKey);
        if (candidate.alreadyClaimed) {
          await this.repository.markObjectDeleted(
            candidate.id,
            candidate.reconciliationAt,
          );
        }
        cleaned += 1;
      } catch {
        // Retry deletion at the next reconciliation interval.
      }
    }

    return cleaned;
  }
}
