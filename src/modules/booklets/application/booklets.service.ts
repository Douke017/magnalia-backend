import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  BOOKLET_MAX_PHOTO_BYTES,
  BOOKLET_MAX_BATCH_BYTES,
  BOOKLET_MAX_PAGES,
  inspectPageFile,
  type PageMimeType,
} from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import {
  BOOKLETS_REPOSITORY_PORT,
  type BookletsRepositoryPort,
  type ConfirmedPageInput,
  type RegisterPageObjectInput,
} from './ports/booklets-repository.port.js';
import {
  BookletExamCycleClosedError,
  BookletFileTooLargeError,
  BookletIdempotencyKeyReusedError,
  type ReadingCorrection,
  type BookletDetail,
  type BookletSummary,
  BookletDependencyUnavailableError,
  type PageDownload,
  type ReceiveBookletInput,
  BookletNotFoundError,
  BookletRemovalConflictError,
  BookletRetryUnavailableError,
  InvalidBookletRequestError,
  InvalidBookletFileTypeError,
} from './types/booklets.types.js';

const MIME_TO_EXTENSION: Record<PageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

interface InspectedPage {
  readonly numero: number;
  readonly filePath: string;
  readonly mimeType: PageMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
}

// Keep the serialized keys stable for stored page fingerprints.
function buildPageFingerprint(
  examId: string,
  enrollmentId: string,
  pages: readonly InspectedPage[],
  completePages: boolean,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        examenId: examId,
        inscripcionId: enrollmentId,
        paginas: pages.map((p) => [
          p.numero,
          p.mimeType,
          p.sizeBytes,
          p.sha256,
        ]),
        ...(completePages ? { hojasCompletas: true } : {}),
      }),
    )
    .digest('hex');
}

function buildRequestFingerprint(
  sectionId: string,
  examId: string,
  enrollmentId: string,
  pages: readonly InspectedPage[],
  completePages: boolean,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        paraleloId: sectionId,
        examenId: examId,
        inscripcionId: enrollmentId,
        paginas: pages.map((p) => [
          p.numero,
          p.mimeType,
          p.sizeBytes,
          p.sha256,
        ]),
        ...(completePages ? { hojasCompletas: true } : {}),
      }),
    )
    .digest('hex');
}

@Injectable()
export class BookletsService {
  constructor(
    @Inject(BOOKLETS_REPOSITORY_PORT)
    private readonly repository: BookletsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async listBooklets(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<BookletSummary[]> {
    const list = await this.repository.listBookletsByExam(
      teacherId,
      sectionId.toLowerCase(),
      examId.toLowerCase(),
    );
    if (!list) {
      throw new BookletNotFoundError();
    }
    return list;
  }

  async getBookletDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
  ): Promise<BookletDetail> {
    const detail = await this.repository.getBookletDetail(
      teacherId,
      sectionId.toLowerCase(),
      examId.toLowerCase(),
      bookletId.toLowerCase(),
    );
    if (!detail) {
      throw new BookletNotFoundError();
    }
    return detail;
  }

  async readPage(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    number: number,
  ): Promise<PageDownload> {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new InvalidBookletRequestError(
        'El numero de pagina debe ser un entero positivo valido.',
      );
    }

    const metadata = await this.repository.getPageMetadata(
      teacherId,
      sectionId.toLowerCase(),
      examId.toLowerCase(),
      bookletId.toLowerCase(),
      number,
    );
    if (!metadata) {
      throw new BookletNotFoundError();
    }

    try {
      const stored = await this.objectStorage.getObjectStream(
        metadata.storageKey,
      );
      return {
        stream: stored.stream,
        mimeType: metadata.mimeType,
        contentLength: stored.contentLength ?? metadata.sizeBytes,
      };
    } catch (error) {
      if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
      ) {
        throw new BookletDependencyUnavailableError(
          'No fue posible recuperar la pagina original desde almacenamiento privado.',
        );
      }
      throw error;
    }
  }

  async receiveBooklet(
    input: ReceiveBookletInput,
  ): Promise<BookletSummary> {
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
    if (!isValidUuid(idempotencyKey)) {
      throw new InvalidBookletRequestError(
        'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }

    const sectionId = input.sectionId.trim().toLowerCase();
    const examId = input.examId.trim().toLowerCase();
    const enrollmentId = input.enrollmentId.trim().toLowerCase();

    if (!isValidUuid(enrollmentId)) {
      throw new InvalidBookletRequestError(
        'inscripcionId debe ser un UUID valido.',
      );
    }

    if (input.pages.length === 0) {
      throw new InvalidBookletRequestError(
        'Debe adjuntar al menos una pagina JPG o PNG en el campo paginas.',
      );
    }

    if (input.pages.length > BOOKLET_MAX_PAGES) {
      throw new BookletFileTooLargeError(
        `Una resolución admite como máximo ${BOOKLET_MAX_PAGES} páginas.`,
      );
    }

    const inspectedPages: InspectedPage[] = [];
    let totalBytes = 0;

    for (let index = 0; index < input.pages.length; index += 1) {
      const pageInput = input.pages[index]!;
      const inspected = await inspectPageFile(
        pageInput.filePath,
        pageInput.declaredMimeType,
        BOOKLET_MAX_PHOTO_BYTES,
      );
      if (!inspected.ok) {
        if (inspected.reason === 'TOO_LARGE') {
          throw new BookletFileTooLargeError(
            'Cada foto de la resolución no puede superar los 8 MiB.',
          );
        }
        throw new InvalidBookletFileTypeError();
      }

      totalBytes += inspected.sizeBytes;
      if (totalBytes > BOOKLET_MAX_BATCH_BYTES) {
        throw new BookletFileTooLargeError(
          'El lote completo de paginas supera el limite maximo de 48 MiB.',
        );
      }

      inspectedPages.push({
        numero: index + 1,
        filePath: pageInput.filePath,
        mimeType: inspected.mimeType,
        sizeBytes: inspected.sizeBytes,
        sha256: inspected.sha256,
      });
    }

    if (!(await this.repository.isExamOwnedByTeacher(input.teacherId, sectionId, examId))) {
      throw new BookletNotFoundError();
    }

    const requestFingerprint = buildRequestFingerprint(
      sectionId,
      examId,
      enrollmentId,
      inspectedPages,
      input.completePages === true,
    );

    const existingHit = await this.repository.findIdempotencyBooklet(
      input.teacherId,
      idempotencyKey,
    );
    if (existingHit) {
      if (existingHit.requestFingerprint === requestFingerprint) {
        return existingHit.booklet;
      }
      throw new BookletIdempotencyKeyReusedError();
    }

    if (
      !(await this.repository.enrollmentBelongsToSection(
        input.teacherId,
        sectionId,
        enrollmentId,
      ))
    ) {
      throw new BookletNotFoundError();
    }

    const pageFingerprint = buildPageFingerprint(
      examId,
      enrollmentId,
      inspectedPages,
      input.completePages === true,
    );

    const fastDedup = await this.repository.linkIdempotencyToDeduplicatedBooklet({
      teacherId: input.teacherId,
      sectionId,
      examId,
      inscripcionId: enrollmentId,
      idempotencyKey,
      requestFingerprint,
      pageFingerprint,
      nowIso: new Date().toISOString(),
    });
    if (fastDedup.result === 'REPLAY' || fastDedup.result === 'DEDUPLICADO') {
      return fastDedup.booklet;
    }
    if (fastDedup.result === 'CLAVE_REUTILIZADA') {
      throw new BookletIdempotencyKeyReusedError();
    }
    if (fastDedup.result === 'NO_ENCONTRADO') {
      throw new BookletNotFoundError();
    }

    await this.repository.requireCurrentTerm({ examId });
    const bookletId = randomUUID();
    const jobId = randomUUID();
    const recordNowMs = Date.now();
    const recordNowIso = new Date(recordNowMs).toISOString();
    const batchTimeoutMs = this.config.s3PutTimeoutMs * inspectedPages.length;
    const batchDeadlineMs = recordNowMs + batchTimeoutMs;
    const reservationExpiresAt = new Date(batchDeadlineMs).toISOString();

    const pendingObjects: RegisterPageObjectInput[] = [];
    const confirmedPages: ConfirmedPageInput[] = [];

    for (const page of inspectedPages) {
      const objectId = randomUUID();
      const pageId = randomUUID();
      const ext = MIME_TO_EXTENSION[page.mimeType];
      const storageKey = `cuadernillos/${sectionId}/${examId}/${bookletId}/${page.numero}-${objectId}.${ext}`;
      pendingObjects.push({
        id: objectId,
        storageKey,
        mimeType: page.mimeType,
        sizeBytes: page.sizeBytes,
        sha256: page.sha256,
        createdAt: recordNowIso,
        reservationExpiresAt,
      });
      confirmedPages.push({
        id: pageId,
        number: page.numero,
        objectId,
      });
    }

    await this.repository.registerPendingObjects(pendingObjects);

    const allObjectIds = pendingObjects.map((item) => item.id);

    try {
      for (let index = 0; index < inspectedPages.length; index += 1) {
        const remainingBatchMs = batchDeadlineMs - Date.now();
        if (remainingBatchMs <= 0) {
          throw new ObjectStorageUnavailableError(
            'Se agotó el plazo total del lote al almacenar las páginas de la resolución.',
          );
        }
        const page = inspectedPages[index]!;
        const object = pendingObjects[index]!;
        await this.objectStorage.putObjectFromFile({
          key: object.storageKey,
          filePath: page.filePath,
          contentType: page.mimeType,
          contentLength: page.sizeBytes,
          timeoutMs: Math.min(this.config.s3PutTimeoutMs, remainingBatchMs),
        });
      }
    } catch (error) {
      const cleanupNowIso = new Date().toISOString();
      await this.scheduleObjectsCleanupBestEffort(allObjectIds, cleanupNowIso);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new BookletDependencyUnavailableError(
          'No fue posible almacenar las páginas privadas de la resolución en este momento.',
        );
      }
      throw error;
    }

    const confirmationNowIso = new Date().toISOString();
    let confirmed: Awaited<ReturnType<BookletsRepositoryPort['confirmBookletWithJob']
    >>;
    try {
      confirmed = (await this.repository.confirmBookletWithJob({
        teacherId: input.teacherId,
        sectionId,
        examId,
        enrollmentId: enrollmentId,
        idempotencyKey,
        requestFingerprint,
        pageFingerprint,
        completePages: input.completePages === true,
        bookletId,
        jobId,
        pages: confirmedPages,
        maxAttempts: this.config.referenceMaxAttempts,
        nowIso: confirmationNowIso,
      }));
    } catch (error) {
      await this.scheduleObjectsCleanupBestEffort(allObjectIds, confirmationNowIso);
      throw error;
    }

    if (confirmed.result === 'CREADO') {
      return confirmed.booklet;
    }

    if (confirmed.result === 'OBJETO_EXPIRADO') {
      throw new BookletDependencyUnavailableError(
        'La confirmación de la resolución venció antes de registrarse. Puedes reenviarla con la misma clave.',
      );
    }
    if (
      confirmed.result === 'REPLAY' ||
      confirmed.result === 'DEDUPLICADO'
    ) {
      return confirmed.booklet;
    }
    if (confirmed.result === 'CLAVE_REUTILIZADA') {
      throw new BookletIdempotencyKeyReusedError();
    }
    if (confirmed.result === 'REVISION_PROTEGIDA') {
      throw new BookletRemovalConflictError();
    }
    if (confirmed.result === 'CICLO_CERRADO') {
      throw new BookletExamCycleClosedError();
    }
    throw new BookletNotFoundError();
  }

  removeBooklet(teacherId: string, sectionId: string, examId: string, bookletId: string, updatedAt: string): Promise<void> {
    return this.repository.removeBooklet(teacherId,sectionId,examId,bookletId,updatedAt);
  }

  correctReading(teacherId:string,sectionId:string,examId:string,bookletId:string,change:ReadingCorrection) {
    return this.repository.correctReading(teacherId,sectionId,examId,bookletId,change);
  }

  async retryBooklet(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
  ): Promise<BookletSummary> {
    const result = await this.repository.requestRetryBooklet(
      teacherId,
      sectionId.toLowerCase(),
      examId.toLowerCase(),
      bookletId.toLowerCase(),
      new Date().toISOString(),
    );
    if (result.result === 'NO_ENCONTRADO') {
      throw new BookletNotFoundError();
    }
    if (result.result === 'REINTENTO_NO_DISPONIBLE') {
      throw new BookletRetryUnavailableError();
    }
    return result.booklet;
  }

  private async scheduleObjectsCleanupBestEffort(
    objectIds: readonly string[],
    nowIso: string,
  ): Promise<void> {
    try {
      await this.repository.scheduleUnconfirmedObjectsCleanup(
        objectIds,
        nowIso,
      );
    } catch {
      // A database failure here must preserve the primary 503 response.
    }
  }
}
