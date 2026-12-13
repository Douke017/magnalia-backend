import type { ProcessingIssueCode } from '../../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../../common/validation/file-magic.js';
import type {
  ReferenceExercise,
  ReferenceStep,
  ResultCriterion,
  StatementDownloadMetadata,
  ExamDetail,
  ExamSummary,
} from '../types/exams.types.js';

export const EXAMS_REPOSITORY_PORT = Symbol('EXAMS_REPOSITORY_PORT');

export interface ExamIdempotencyHit {
  readonly requestFingerprint: string;
  readonly exam: ExamSummary;
}

export interface RegisterPendingObjectInput {
  readonly id: string;
  readonly storageKey: string;
  readonly mimeType: StatementMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
}

export interface ConfirmExamWithJobInput {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly itemId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly statementObjectId: string;
  readonly examId: string;
  readonly jobId: string;
  readonly title: string;
  readonly maximumScore: number | null;
  readonly maxAttempts: number;
  readonly nowIso: string;
}

export type ConfirmExamWithJobResult =
  | { readonly result: 'CREADO'; readonly exam: ExamSummary }
  | { readonly result: 'REPLAY'; readonly exam: ExamSummary }
  | { readonly result: 'CLAVE_REUTILIZADA' }
  | { readonly result: 'NO_ENCONTRADO' }
  | { readonly result: 'OBJETO_EXPIRADO' };

export type RequestRetryResult =
  | { readonly result: 'ACEPTADO'; readonly exam: ExamSummary }
  | { readonly result: 'NO_ENCONTRADO' }
  | { readonly result: 'REINTENTO_NO_DISPONIBLE' };

export interface ClaimedReferenceJob {
  readonly jobId: string;
  readonly examId: string;
  readonly statementObjectId: string;
  readonly storageKey: string;
  readonly mimeType: StatementMimeType;
  readonly statementSha256: string;
  readonly maximumScore: number | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseToken: string;
}

export interface ReconcilablePendingObject {
  readonly id: string;
  readonly storageKey: string;
  readonly alreadyClaimed: boolean;
  readonly reconciliationAt: string;
}

export interface ConfirmReferenceInput {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly examId: string;
  readonly exerciseId: string;
  readonly baseVersionId: string;
  readonly key: string;
  readonly fingerprint: string;
  readonly steps: readonly ReferenceStep[];
  readonly criterion?: ResultCriterion | null;
  readonly nowIso: string;
}

export type ConfirmReferenceResult =
  | { readonly kind: 'confirmed'; readonly exam: ExamDetail }
  | { readonly kind: 'stale'; readonly versionId: string }
  | { readonly kind: 'missing' | 'unavailable' | 'key_reused' | 'grouping_exercise' };

export type ExamEvent =
  | { readonly tipo: 'referencia'; readonly examenId: string; readonly cambio: 'estado' | 'version' }
  | { readonly tipo: 'cuadernillo'; readonly examenId: string; readonly cuadernilloId: string;
      readonly cambio: 'recepcion' | 'avance' | 'estado' | 'informe' };

export interface ExamsRepositoryPort {
  isExamOwner(teacherId: string, sectionId: string, examId: string): boolean;
  getExamEventCursor(examId: string): number;
  listExamEvents(examId: string, after: number): readonly { id: number; event: ExamEvent }[];
  confirmReference(input: ConfirmReferenceInput): ConfirmReferenceResult;
  isSectionOwner(teacherId: string, sectionId: string): boolean;
  itemBelongsToSection(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): boolean;
  listExamsBySection(
    teacherId: string,
    sectionId: string,
  ): ExamSummary[] | null;
  getExamDetail(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): ExamDetail | null;
  getStatementMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): StatementDownloadMetadata | null;
  findIdempotencyExam(
    teacherId: string,
    idempotencyKey: string,
  ): ExamIdempotencyHit | null;
  registerPendingObject(input: RegisterPendingObjectInput): void;
  scheduleUnconfirmedObjectCleanup(
    objectId: string,
    nowIso: string,
  ): void;
  markObjectDeleted(
    objectId: string,
    expectedReconciliationAt?: string,
  ): void;
  confirmExamWithJob(
    input: ConfirmExamWithJobInput,
  ): ConfirmExamWithJobResult;
  requestRetryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
    nowIso: string,
  ): RequestRetryResult;
  claimNextReferenceJob(
    nowIso: string,
    leaseSeconds: number,
  ): ClaimedReferenceJob | null;
  renewJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): boolean;
  completeReferenceJob(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly referenceId: string;
    readonly statementObjectId: string;
    readonly statementSha256: string;
    readonly modelo: string;
    readonly ejercicios: readonly ReferenceExercise[];
    readonly nowIso: string;
  }): boolean;
  markReferenceJobIncomplete(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly mensaje: string;
    readonly nowIso: string;
  }): boolean;
  markReferenceJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
  }): boolean;
  claimPendingObjectsForCleanup(
    cutoffIso: string,
    nowIso: string,
    limit: number,
  ): ReconcilablePendingObject[];
}
