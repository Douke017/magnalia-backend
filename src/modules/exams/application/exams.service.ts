import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  STATEMENT_MAX_FILE_BYTES,
  type StatementMimeType,
  inspectStatementFile,
} from '../../../common/validation/file-magic.js';
import { isScoreValue } from '../../../common/validation/score-precision.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  ArtifactCache,
  prepareUtf8Artifact,
} from '../../../storage/artifact-cache.js';
import {
  parseExerciseSolutionDocument,
  resolveVerifiedExerciseStatement,
  serializeExerciseSolutionMarkdown,
} from '../../../storage/markdown-solution.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import { identifyReferenceExercise } from '../domain/reference-exercises.js';
import {
  EXAMS_REPOSITORY_PORT,
  type ConfirmReferenceInput,
  type ConfirmReferenceResult,
  type ExamEvent,
  type ExamsRepositoryPort,
  type StoredExamDetailRecord,
} from './ports/exams-repository.port.js';
import { normalizeStoredResultCriterion } from './result-criterion-parser.js';
import {
  ExamDependencyUnavailableError,
  ExamNotFoundError,
  IdempotencyKeyReusedError,
  InvalidExamRequestError,
  InvalidStatementFileTypeError,
  RetryUnavailableError,
  StatementFileTooLargeError,
  type ExamDetail,
  type ExamSummary,
  type ReferenceEntry,
  type WeightImpactPreview,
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
  const canonical = [
    params.sectionId,
    params.elementoId,
    params.titulo,
    params.puntajeMaximo === null ? 'NULL' : String(params.puntajeMaximo),
    params.mimeType,
    String(params.sizeBytes),
    params.sha256,
  ].join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function normalizeTitle(raw: string): string {
  const trimmed = raw.trim();
  const len = Array.from(trimmed).length;
  if (len < 1 || len > 180) {
    throw new InvalidExamRequestError(
      'El título del enunciado debe tener entre 1 y 180 caracteres.',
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
    private readonly artifactCache: ArtifactCache,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async isExamOwner(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<boolean> {
    return await this.repository.isExamOwner(teacherId, sectionId, examId);
  }

  async subscribeExamEvents(
    teacherId: string,
    sectionId: string,
    examId: string,
    onEvent: (event: ExamEvent) => void,
    onDisconnect?: () => void,
  ): Promise<() => void> {
    if (!(await this.repository.isExamOwner(teacherId, sectionId, examId))) {
      throw new ExamNotFoundError();
    }
    return await this.repository.subscribeExamEvents(
      examId,
      onEvent,
      onDisconnect,
    );
  }

  async listExams(teacherId: string, sectionId: string): Promise<ExamSummary[]> {
    const items = await this.repository.listExamsBySection(
      teacherId,
      sectionId,
    );
    if (!items) {
      throw new ExamNotFoundError();
    }
    return items;
  }

  async previewWeightImpact(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<WeightImpactPreview> {
    const preview = await this.repository.previewWeightImpact(
      teacherId,
      sectionId,
      examId,
    );
    if (!preview) {
      throw new ExamNotFoundError();
    }
    return preview;
  }

  private async hydrateExamDetail(
    record: StoredExamDetailRecord,
  ): Promise<ExamDetail> {
    if (
      record.estadoReferencia !== 'LISTA' ||
      record.referenciaVersion === null
    ) {
      return {
        id: record.id,
        elementoId: record.elementoId,
        titulo: record.titulo,
        puntajeMaximo: record.puntajeMaximo,
        estadoReferencia: record.estadoReferencia,
        ...(record.estadoCiclo ? { estadoCiclo: record.estadoCiclo } : {}),
        actualizadoEn: record.actualizadoEn,
        referenciaVersion: null,
        referencia: [],
        incidencia: record.incidencia,
      };
    }

    const reference: ReferenceEntry[] = [];
    try {
      for (const item of record.ejercicios) {
        if (!item.solucionStorageKey || !item.solucionSha256) {
          throw new ObjectNotFoundError();
        }
        const markdown = await this.artifactCache.getTextBySha256(
          item.solucionStorageKey,
          item.solucionSha256,
        );
        const parsedDocument = parseExerciseSolutionDocument(markdown);
        const steps = parsedDocument.steps;
        const { key, parentKey } = identifyReferenceExercise(
          item.etiquetaEjercicio,
        );
        const criterion =
          item.resultadoEsperado !== null
            ? normalizeStoredResultCriterion({
                resultadoEsperado: item.resultadoEsperado,
                puntajeMaximo: item.puntajeMaximo,
              })
            : null;
        const statement = resolveVerifiedExerciseStatement({
          storedStatementLatex: item.enunciadoLatex,
          exerciseLabel: item.etiquetaEjercicio,
          parsedDocument,
        });
        reference.push({
          ...(statement ? { enunciado: statement } : {}),
          ejercicioId: item.ejercicioId,
          ejercicio: item.etiquetaEjercicio,
          claveEjercicio: key,
          clavePadre: parentKey,
          pasos: steps,
          criterioResultado: criterion,
        });
      }
    } catch (error) {
      if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
      ) {
        throw new ExamDependencyUnavailableError(
          'La solucion desarrollada en almacenamiento privado no esta disponible temporalmente.',
        );
      }
      throw error;
    }

    return {
      id: record.id,
      elementoId: record.elementoId,
      titulo: record.titulo,
      puntajeMaximo: record.puntajeMaximo,
      estadoReferencia: record.estadoReferencia,
      ...(record.estadoCiclo ? { estadoCiclo: record.estadoCiclo } : {}),
      actualizadoEn: record.actualizadoEn,
      referenciaVersion: record.referenciaVersion,
      referencia: reference,
      incidencia: record.incidencia,
    };
  }

  async confirmReference(
    input: Omit<ConfirmReferenceInput, 'fingerprint' | 'nowIso'>,
  ): Promise<ConfirmReferenceResult> {
    const criterionPart =
      input.criterion === undefined
        ? 'OMIT'
        : input.criterion === null
          ? 'NULL'
          : `${input.criterion.resultadoEsperado}|${input.criterion.puntajeMaximo ?? 'NULL'}`;
    const fingerprint = createHash('sha256')
      .update(
        [
          input.exerciseId,
          input.baseVersionId,
          criterionPart,
          ...input.steps.map((s) => `${s.numero}:${s.latex}`),
        ].join('\n'),
        'utf8',
      )
      .digest('hex');

    const preparedCheck = await this.repository.prepareReferenceConfirmation({
      teacherId: input.teacherId,
      sectionId: input.sectionId,
      examId: input.examId,
      exerciseId: input.exerciseId,
      baseVersionId: input.baseVersionId,
      key: input.key,
      fingerprint,
      hasCriterion: Boolean(input.criterion),
    });

    if (preparedCheck.kind === 'replay') {
      const detail = await this.getExamDetail(
        input.teacherId,
        input.sectionId,
        input.examId,
      );
      return { kind: 'confirmed', exam: detail };
    }
    if (preparedCheck.kind !== 'ready') {
      return preparedCheck;
    }

    await this.repository.requireCurrentTerm({ sectionId: input.sectionId });

    let currentParsedDocument: ReturnType<typeof parseExerciseSolutionDocument> | null =
      null;
    if (
      preparedCheck.currentSolutionStorageKey &&
      preparedCheck.currentSolutionSha256
    ) {
      try {
        const currentMarkdown = await this.artifactCache.getTextBySha256(
          preparedCheck.currentSolutionStorageKey,
          preparedCheck.currentSolutionSha256,
        );
        currentParsedDocument = parseExerciseSolutionDocument(currentMarkdown);
      } catch (error) {
        if (
          error instanceof ObjectStorageUnavailableError ||
          error instanceof ObjectNotFoundError
        ) {
          throw new ExamDependencyUnavailableError(
            'La solucion desarrollada en almacenamiento privado no esta disponible temporalmente.',
          );
        }
        throw error;
      }
    }

    const verifiedStatement = resolveVerifiedExerciseStatement({
      storedStatementLatex: preparedCheck.statementLatex,
      exerciseLabel: preparedCheck.exerciseLabel,
      parsedDocument: currentParsedDocument,
    });

    const solutionObjectId = randomUUID();
    const newVersionId = randomUUID();
    const storageKey = `soluciones/${input.examId}/${input.exerciseId}/${solutionObjectId}.md`;
    const markdown = serializeExerciseSolutionMarkdown({
      exerciseLabel: preparedCheck.exerciseLabel,
      exerciseKey: preparedCheck.exerciseKey,
      ...(preparedCheck.subjectCode
        ? { subjectCode: preparedCheck.subjectCode }
        : {}),
      ...(preparedCheck.subjectName
        ? { subjectName: preparedCheck.subjectName }
        : {}),
      ...(preparedCheck.competencyElement
        ? { competencyElement: preparedCheck.competencyElement }
        : {}),
      ...(verifiedStatement ? { statementLatex: verifiedStatement } : {}),
      steps: input.steps,
    });
    const artifact = prepareUtf8Artifact(markdown);
    const createdNowIso = new Date().toISOString();

    await this.repository.registerPendingObject({
      id: solutionObjectId,
      purpose: 'SOLUCION_EJERCICIO',
      storageKey,
      mimeType: 'text/markdown',
      sizeBytes: artifact.sizeBytes,
      sha256: artifact.sha256,
      createdAt: createdNowIso,
    });

    try {
      await this.artifactCache.putTextArtifact({
        key: storageKey,
        contentType: 'text/markdown',
        text: markdown,
      });
    } catch (error) {
      await this.scheduleObjectCleanupBestEffort(solutionObjectId);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new ExamDependencyUnavailableError(
          'No fue posible almacenar la solucion desarrollada en Cloudflare R2/S3.',
        );
      }
      throw error;
    }

    const commitNowIso = new Date().toISOString();
    let committed: Awaited<
      ReturnType<ExamsRepositoryPort['commitReferenceConfirmation']>
    >;
    try {
      committed = await this.repository.commitReferenceConfirmation({
        teacherId: input.teacherId,
        sectionId: input.sectionId,
        examId: input.examId,
        exerciseId: input.exerciseId,
        baseVersionId: input.baseVersionId,
        newVersionId,
        solutionObjectId,
        normalizedStatementLatex: verifiedStatement ?? '',
        key: input.key,
        fingerprint,
        criterion: input.criterion,
        nowIso: commitNowIso,
      });
    } catch (error) {
      await this.scheduleObjectCleanupBestEffort(solutionObjectId);
      throw error;
    }

    if (committed.kind === 'confirmed' || committed.kind === 'replay') {
      if (committed.kind === 'replay') {
        await this.cleanupUnconfirmedObjectBestEffort(
          solutionObjectId,
          storageKey,
          commitNowIso,
        );
      }
      const detail = await this.getExamDetail(
        input.teacherId,
        input.sectionId,
        input.examId,
      );
      return { kind: 'confirmed', exam: detail };
    }

    await this.cleanupUnconfirmedObjectBestEffort(
      solutionObjectId,
      storageKey,
      commitNowIso,
    );

    if (committed.kind === 'object_expired') {
      throw new ExamDependencyUnavailableError(
        'La confirmacion de la solucion expiro antes de asentarse; intente nuevamente.',
      );
    }
    return committed;
  }

  async getExamDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<ExamDetail> {
    const record = await this.repository.getExamDetailRecord(
      teacherId,
      sectionId,
      examId,
    );
    if (!record) {
      throw new ExamNotFoundError();
    }
    return await this.hydrateExamDetail(record);
  }

  async downloadStatement(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StatementDownloadResult> {
    const meta = await this.repository.getStatementMetadata(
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

    if (input.maximumScore !== null && (!isScoreValue(input.maximumScore) || input.maximumScore > 100)) {
      throw new InvalidExamRequestError(
        'El puntaje máximo debe estar entre 0 y 100, con hasta dos decimales.',
      );
    }

    // A zero maximum requests a qualitative review without a numeric scale.
    const maximumScore = input.maximumScore === 0 ? null : input.maximumScore;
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

    if (!(await this.repository.isSectionOwner(input.teacherId, input.sectionId))) {
      throw new ExamNotFoundError();
    }

    const requestFingerprint = computeRequestFingerprint({
      sectionId: input.sectionId,
      elementoId: itemId,
      titulo: title,
      puntajeMaximo: maximumScore,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
    });

    const existingHit = await this.repository.findIdempotencyExam(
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
      !(await this.repository.itemBelongsToSection(
        input.teacherId,
        input.sectionId,
        itemId,
      ))
    ) {
      throw new ExamNotFoundError();
    }

    await this.repository.requireCurrentTerm({ sectionId: input.sectionId });
    const objectId = randomUUID();
    const examId = randomUUID();
    const jobId = randomUUID();
    const ext = MIME_TO_EXTENSION[inspected.mimeType];
    const storageKey = `enunciados/${input.sectionId}/${examId}/${objectId}.${ext}`;
    const nowIso = new Date().toISOString();

    await this.repository.registerPendingObject({
      id: objectId,
      purpose: 'ENUNCIADO_PDF',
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
      await this.scheduleObjectCleanupBestEffort(objectId);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new ExamDependencyUnavailableError(
          'No fue posible almacenar el enunciado privado en este momento.',
        );
      }
      throw error;
    }

    const confirmationNowIso = new Date().toISOString();
    let confirmed: Awaited<ReturnType<ExamsRepositoryPort['confirmExamWithJob']>>;
    try {
      confirmed = await this.repository.confirmExamWithJob({
        teacherId: input.teacherId,
        sectionId: input.sectionId,
        itemId,
        idempotencyKey,
        requestFingerprint,
        statementObjectId: objectId,
        examId,
        jobId,
        title,
        maximumScore,
        maxAttempts: this.config.referenceMaxAttempts,
        nowIso: confirmationNowIso,
      });
    } catch (error) {
      await this.scheduleObjectCleanupBestEffort(objectId);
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

  async retryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<ExamSummary> {
    const result = await this.repository.requestRetryReference(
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

  private async scheduleObjectCleanupBestEffort(objectId: string): Promise<void> {
    try {
      await this.repository.scheduleUnconfirmedObjectCleanup(
        objectId,
        new Date().toISOString(),
      );
    } catch {
      // Preserve primary error response if cleanup scheduling fails.
    }
  }

  private async cleanupUnconfirmedObjectBestEffort(
    objectId: string,
    storageKey: string,
    expectedReconciliationAt?: string,
  ): Promise<void> {
    try {
      await this.objectStorage.deleteObject(storageKey);
      await this.repository.markObjectDeleted(objectId, expectedReconciliationAt);
    } catch {
      // Leave object in PENDIENTE with reconciliacion_en set for background cleanup.
    }
  }
}
