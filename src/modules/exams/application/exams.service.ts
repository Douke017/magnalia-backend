import { createHash, randomUUID } from 'node:crypto';
import type { ConfirmReferenceInput, ConfirmReferenceResult } from './ports/exams-repository.port.js';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  STATEMENT_MAX_FILE_BYTES,
  type StatementMimeType,
  inspectStatementFile,
} from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import { isScoreMaximum } from '../../../common/validation/score-precision.js';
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
  StatementFileTooLargeError,
  IdempotencyKeyReusedError,
  ExamDependencyUnavailableError,
  type ExamDetail,
  type ExamSummary,
  ExamNotFoundError,
  RetryUnavailableError,
  InvalidExamRequestError,
  InvalidStatementFileTypeError,
} from './types/exams.types.js';

export interface RegisterExamInput {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly idempotencyKey: string;
  readonly itemId: string;
  readonly title: string;
  readonly maximumScore: number | null;
  readonly filePath: string;
  readonly declaredMimeType: string | undefined;
}

export interface StatementDownloadResult {
  readonly stream: Readable;
  readonly mimeType: StatementMimeType;
  readonly contentLength?: number;
  readonly safeFileName: string;
}

const MIME_TO_EXTENSION: Record<StatementMimeType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

function computeRequestFingerprint(params: {
  readonly sectionId: string;
  readonly elementoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly mimeType: StatementMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
}): string {
  const canonical = JSON.stringify([
    params.sectionId,
    params.elementoId,
    params.titulo,
    params.puntajeMaximo,
    params.mimeType,
    params.sizeBytes,
    params.sha256,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

function normalizeTitle(raw: string): string {
  const trimmed = raw.trim();
  const len = Array.from(trimmed).length;
  if (len < 1 || len > 180) {
    throw new InvalidExamRequestError(
      'El titulo del examen debe tener entre 1 y 180 caracteres.',
    );
  }
  return trimmed;
}

@Injectable()
export class ExamsService {
  constructor(
    @Inject(EXAMS_REPOSITORY_PORT)
    private readonly repository: ExamsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  listExams(teacherId: string, sectionId: string): ExamSummary[] {
    const items = this.repository.listExamsBySection(
      teacherId,
      sectionId,
    );
    if (!items) {
      throw new ExamNotFoundError();
    }
    return items;
  }

  confirmReference(input: Omit<ConfirmReferenceInput, 'fingerprint' | 'nowIso'>): ConfirmReferenceResult {
    const fingerprint = createHash('sha256').update(JSON.stringify([
      input.exerciseId, input.baseVersionId, input.steps,
      ...(input.criterion === undefined ? [] : [input.criterion]),
    ])).digest('hex');
    return this.repository.confirmReference({
      ...input, fingerprint, nowIso: new Date().toISOString(),
    });
  }

  getExamDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): ExamDetail {
    const detail = this.repository.getExamDetail(
      teacherId,
      sectionId,
      examId,
    );
    if (!detail) {
      throw new ExamNotFoundError();
    }
    return detail;
  }

  async downloadStatement(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StatementDownloadResult> {
    const meta = this.repository.getStatementMetadata(
      teacherId,
      sectionId,
      examId,
    );
    if (!meta) {
      throw new ExamNotFoundError();
    }

    try {
      const stored = await this.objectStorage.getObjectStream(
        meta.storageKey,
      );
      const ext = MIME_TO_EXTENSION[meta.mimeType];
      return {
        stream: stored.stream,
        mimeType: meta.mimeType,
        contentLength: stored.contentLength ?? meta.sizeBytes,
        safeFileName: `enunciado-${meta.examId.slice(0, 8)}.${ext}`,
      };
    } catch (error) {
      if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
      ) {
        throw new ExamDependencyUnavailableError(
          'El enunciado privado no esta disponible temporalmente en almacenamiento.',
        );
      }
      throw error;
    }
  }

  async registerExam(input: RegisterExamInput): Promise<ExamSummary> {
    if (!isValidUuid(input.idempotencyKey)) {
      throw new InvalidExamRequestError(
        'La cabecera Idempotency-Key debe ser un UUID valido.',
      );
    }
    if (!isValidUuid(input.itemId)) {
      throw new InvalidExamRequestError(
        'El campo elementoId debe ser un UUID valido.',
      );
    }

    const idempotencyKey = input.idempotencyKey.toLowerCase();
    const itemId = input.itemId.toLowerCase();
    const title = normalizeTitle(input.title);

    if (input.maximumScore !== null && !isScoreMaximum(input.maximumScore)) {
      throw new InvalidExamRequestError(
        'puntajeMaximo debe ser mayor a 0 y menor o igual a 1000, con hasta dos decimales.',
      );
    }

    const inspected = await inspectStatementFile(
      input.filePath,
      input.declaredMimeType,
      STATEMENT_MAX_FILE_BYTES,
    );
    if (!inspected.ok) {
      if (inspected.reason === 'TOO_LARGE') {
        throw new StatementFileTooLargeError();
      }
      throw new InvalidStatementFileTypeError();
    }

    if (!this.repository.isSectionOwner(input.teacherId, input.sectionId)) {
      throw new ExamNotFoundError();
    }

    const requestFingerprint = computeRequestFingerprint({
      sectionId: input.sectionId,
      elementoId: itemId,
      titulo: title,
      puntajeMaximo: input.maximumScore,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
    });

    const existingHit = this.repository.findIdempotencyExam(
      input.teacherId,
      idempotencyKey,
    );
    if (existingHit) {
      if (existingHit.requestFingerprint === requestFingerprint) {
        return existingHit.exam;
      }
      throw new IdempotencyKeyReusedError();
    }

    if (
      !this.repository.itemBelongsToSection(
        input.teacherId,
        input.sectionId,
        itemId,
      )
    ) {
      throw new ExamNotFoundError();
    }

    const objectId = randomUUID();
    const examId = randomUUID();
    const jobId = randomUUID();
    const ext = MIME_TO_EXTENSION[inspected.mimeType];
    const storageKey = `enunciados/${input.sectionId}/${examId}/${objectId}.${ext}`;
    const nowIso = new Date().toISOString();

    this.repository.registerPendingObject({
      id: objectId,
      storageKey,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
      createdAt: nowIso,
    });

    try {
      await this.objectStorage.putObjectFromFile({
        key: storageKey,
        filePath: input.filePath,
        contentType: inspected.mimeType,
        contentLength: inspected.sizeBytes,
      });
    } catch (error) {
      this.scheduleObjectCleanupBestEffort(objectId);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new ExamDependencyUnavailableError(
          'No fue posible almacenar el enunciado privado en este momento.',
        );
      }
      throw error;
    }

    const confirmationNowIso = new Date().toISOString();
    let confirmed: ReturnType<
      ExamsRepositoryPort['confirmExamWithJob']
    >;
    try {
      confirmed = this.repository.confirmExamWithJob({
        teacherId: input.teacherId,
        sectionId: input.sectionId,
        itemId: itemId,
        idempotencyKey,
        requestFingerprint,
        statementObjectId: objectId,
        examId,
        jobId,
        title: title,
        maximumScore: input.maximumScore,
        maxAttempts: this.config.referenceMaxAttempts,
        nowIso: confirmationNowIso,
      });
    } catch (error) {
      this.scheduleObjectCleanupBestEffort(objectId);
      throw error;
    }

    if (confirmed.result === 'CREADO') {
      return confirmed.exam;
    }

    await this.cleanupUnconfirmedObjectBestEffort(
      objectId,
      storageKey,
      confirmationNowIso,
    );

    if (confirmed.result === 'OBJETO_EXPIRADO') {
      throw new ExamDependencyUnavailableError(
        'La confirmacion del enunciado expiro antes de asentarse; puede reenviar con la misma clave.',
      );
    }

    if (confirmed.result === 'REPLAY') {
      return confirmed.exam;
    }
    if (confirmed.result === 'CLAVE_REUTILIZADA') {
      throw new IdempotencyKeyReusedError();
    }
    throw new ExamNotFoundError();
  }

  retryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): ExamSummary {
    const result = this.repository.requestRetryReference(
      teacherId,
      sectionId,
      examId,
      new Date().toISOString(),
    );
    if (result.result === 'NO_ENCONTRADO') {
      throw new ExamNotFoundError();
    }
    if (result.result === 'REINTENTO_NO_DISPONIBLE') {
      throw new RetryUnavailableError();
    }
    return result.exam;
  }

  private scheduleObjectCleanupBestEffort(objectId: string): void {
    try {
      this.repository.scheduleUnconfirmedObjectCleanup(
        objectId,
        new Date().toISOString(),
      );
    } catch {
      // A SQLite failure here must preserve the primary 503 response.
    }
  }

  private async cleanupUnconfirmedObjectBestEffort(
    objectId: string,
    storageKey: string,
    expectedReconciliationAt?: string,
  ): Promise<void> {
    try {
      await this.objectStorage.deleteObject(storageKey);
      this.repository.markObjectDeleted(objectId, expectedReconciliationAt);
    } catch {
      // Keep the object in PENDIENTE with reconciliacion_en set for retrying deletion.
    }
  }
}
