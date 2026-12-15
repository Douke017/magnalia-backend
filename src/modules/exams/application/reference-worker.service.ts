import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import {
  EXAMS_REPOSITORY_PORT,
  type ExamsRepositoryPort,
} from './ports/exams-repository.port.js';
import {
  REFERENCE_SOLVER_PORT,
  ReferenceProviderUnavailableError,
  InvalidReferenceResultError,
  type ReferenceSolverPort,
} from './ports/reference-solver.port.js';
import { sanitizeIssueMessage } from './reference-validation.js';

export type ProcessReferenceJobResult =
  | { readonly processed: false }
  | {
      readonly processed: true;
      readonly jobId: string;
      readonly examId: string;
      readonly finalStatus: 'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA' | 'DESCARTADO';
    };

@Injectable()
export class ReferenceWorkerService {
  constructor(
    @Inject(EXAMS_REPOSITORY_PORT)
    private readonly repository: ExamsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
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
        leaseLost = true;
        clearInterval(heartbeatTimer);
      } finally {
        renewingLease = false;
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();

    try {
      const bytes = await this.objectStorage.getObjectBytes(
        claimed.storageKey,
      );

      const solved = await this.solver.solveStatement({
        bytes,
        mimeType: claimed.mimeType,
        maximumScore: claimed.maximumScore,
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

      const applied = await this.repository.completeReferenceJob({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        examId: claimed.examId,
        referenceId: randomUUID(),
        statementObjectId: claimed.statementObjectId,
        statementSha256: claimed.statementSha256,
        modelo: solved.model.trim() || this.config.referenceSolverModel,
        ejercicios: solved.exercises,
        nowIso: new Date().toISOString(),
      });

      return {
        processed: true,
        jobId: claimed.jobId,
        examId: claimed.examId,
        finalStatus: applied ? 'LISTA' : 'DESCARTADO',
      };
    } catch (error) {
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

      const temporaryMessage =
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
          ? 'No fue posible leer el enunciado privado desde almacenamiento.'
          : error instanceof ReferenceProviderUnavailableError
            ? sanitizeIssueMessage(
                error.message,
                'El proveedor de referencia no esta disponible temporalmente.',
              )
            : 'Ocurrio un fallo temporal al generar la solucion de referencia.';

      const applied = await this.repository.markReferenceJobFailed({
        jobId: claimed.jobId,
        leaseToken: claimed.leaseToken,
        examId: claimed.examId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: temporaryMessage,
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
        // Keep the object claimed so reconciliacion_en prevents late confirmation.
        // Retry deletion at the next reconciliation interval.
      }
    }

    return cleaned;
  }
}
