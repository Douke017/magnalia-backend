import type { ProcessingIssueCode } from '../../../../common/constants/app.constants.js';
import type { BookletStage } from './booklet-pipeline.port.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type {
  ReadingCorrection,
  BookletDetail,
  BookletSummary,
  Phase1Observation,
  PageDownloadMetadata,
  TranscribedStep,
} from '../types/booklets.types.js';

export const BOOKLETS_REPOSITORY_PORT = Symbol(
  'BOOKLETS_REPOSITORY_PORT',
);

export interface BookletIdempotencyHit {
  readonly requestFingerprint: string;
  readonly booklet: BookletSummary;
}

export interface RegisterPageObjectInput {
  readonly id: string;
  readonly storageKey: string;
  readonly mimeType: PageMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly reservationExpiresAt: string;
}

export interface ConfirmedPageInput {
  readonly id: string;
  readonly number: number;
  readonly objectId: string;
}

export interface ConfirmBookletWithJobInput {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly examId: string;
  readonly enrollmentId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly pageFingerprint: string;
  readonly completePages: boolean;
  readonly bookletId: string;
  readonly jobId: string;
  readonly pages: readonly ConfirmedPageInput[];
  readonly maxAttempts: number;
  readonly nowIso: string;
}

export type ConfirmBookletWithJobResult =
  | { readonly result: 'CREADO'; readonly booklet: BookletSummary }
  | { readonly result: 'REPLAY'; readonly booklet: BookletSummary }
  | {
      readonly result: 'DEDUPLICADO';
      readonly booklet: BookletSummary;
    }
  | { readonly result: 'CLAVE_REUTILIZADA' }
  | { readonly result: 'NO_ENCONTRADO' }
  | { readonly result: 'OBJETO_EXPIRADO' }
  | { readonly result: 'REVISION_PROTEGIDA' }
  | { readonly result: 'CICLO_CERRADO' };

export type LinkDeduplicatedBookletResult =
  | { readonly result: 'SIN_COINCIDENCIA' }
  | { readonly result: 'REPLAY'; readonly booklet: BookletSummary }
  | {
      readonly result: 'DEDUPLICADO';
      readonly booklet: BookletSummary;
    }
  | { readonly result: 'CLAVE_REUTILIZADA' }
  | { readonly result: 'NO_ENCONTRADO' };

export type RequestBookletRetryResult =
  | { readonly result: 'ACEPTADO'; readonly booklet: BookletSummary }
  | { readonly result: 'NO_ENCONTRADO' }
  | { readonly result: 'REINTENTO_NO_DISPONIBLE' };

export interface BookletJobPage {
  readonly number: number;
  readonly mimeType: PageMimeType;
  readonly storageKey: string;
}

export interface ClaimedBookletJob {
  readonly jobId: string;
  readonly bookletId: string;
  readonly examId: string;
  readonly version: number;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseToken: string;
  readonly stage: BookletStage;
  readonly pages: readonly BookletJobPage[];
}

export interface BookletsRepositoryPort {
  removeBooklet(teacherId: string, sectionId: string, examId: string, bookletId: string, updatedAt: string): Promise<void>;
  correctReading(teacherId:string,sectionId:string,examId:string,bookletId:string,change: ReadingCorrection): Promise<BookletSummary>;
  requireCurrentTerm(scope: { sectionId: string } | { examId: string }): Promise<void>;
  isExamOwnedByTeacher(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<boolean>;
  enrollmentBelongsToSection(
    teacherId: string,
    sectionId: string,
    enrollmentId: string,
  ): Promise<boolean>;
  listBookletsByExam(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<BookletSummary[] | null>;
  getBookletDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
  ): Promise<BookletDetail | null>;
  getPageMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    number: number,
  ): Promise<PageDownloadMetadata | null>;
  findIdempotencyBooklet(
    teacherId: string,
    idempotencyKey: string,
  ): Promise<BookletIdempotencyHit | null>;
  linkIdempotencyToDeduplicatedBooklet(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly inscripcionId: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
    readonly pageFingerprint: string;
    readonly nowIso: string;
  }): Promise<LinkDeduplicatedBookletResult>;
  registerPendingObjects(
    objects: readonly RegisterPageObjectInput[],
  ): Promise<void>;
  scheduleUnconfirmedObjectsCleanup(
    objectIds: readonly string[],
    nowIso: string,
  ): Promise<void>;
  confirmBookletWithJob(
    input: ConfirmBookletWithJobInput,
  ): Promise<ConfirmBookletWithJobResult>;
  requestRetryBooklet(
    teacherId: string,
    sectionId: string,
    examId: string,
    bookletId: string,
    nowIso: string,
  ): Promise<RequestBookletRetryResult>;
  claimNextBookletJob(
    nowIso: string,
    leaseSeconds: number,
    continuePipeline?: boolean,
  ): Promise<ClaimedBookletJob | null>;
  renewBookletJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): Promise<boolean>;
  finalizeBookletTranscription(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly examId: string;
    readonly continuePipeline?: boolean;
    readonly nowIso: string;
  }): Promise<boolean>;
  markBookletJobForReview(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly reintentable: boolean;
    readonly observaciones?: readonly Phase1Observation[];
    readonly transcripcion?: readonly TranscribedStep[];
    readonly nowIso: string;
  }): Promise<boolean>;
  markBookletJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly bookletId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
  }): Promise<boolean>;
}
