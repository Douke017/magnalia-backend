import type { ProcessingIssueCode } from '../../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../../common/validation/file-magic.js';
import type {
  ReferenceStep,
  ResultCriterion,
  StatementDownloadMetadata,
  ExamDetail,
  ExamSummary,
  ProcessingIssue,
  WeightImpactPreview,
} from '../types/exams.types.js';

export const EXAMS_REPOSITORY_PORT = Symbol('EXAMS_REPOSITORY_PORT');

export interface ExamIdempotencyHit {
  readonly requestFingerprint: string;
  readonly exam: ExamSummary;
}

export interface RegisterPendingObjectInput {
  readonly id: string;
  readonly purpose?: 'ENUNCIADO_PDF' | 'SOLUCION_EJERCICIO';
  readonly storageKey: string;
  readonly mimeType: StatementMimeType | 'text/markdown';
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
}

export interface StoredExerciseSolutionRecord {
  readonly ejercicioId: string;
  readonly orden: number;
  readonly claveEjercicio: string;
  readonly etiquetaEjercicio: string;
  readonly enunciadoLatex?: string;
  readonly grupoRubricaCodigo: string;
  readonly solucionObjetoId: string | null;
  readonly solucionStorageKey: string | null;
  readonly solucionSha256: string | null;
  readonly resultadoEsperado: string | null;
  readonly puntajeMaximo: number | null;
}

export interface StoredExamDetailRecord extends ExamSummary {
  readonly referenciaVersion: string | null;
  readonly ejercicios: readonly StoredExerciseSolutionRecord[];
  readonly incidencia: readonly ProcessingIssue[];
}

export interface PreparedSolvedExerciseRecord {
  readonly ejercicioId: string;
  readonly orden: number;
  readonly claveEjercicio: string;
  readonly etiquetaEjercicio: string;
  readonly enunciadoLatex: string;
  readonly solucionObjectId: string;
  readonly resultadoEsperado: string | null;
  readonly puntajeMaximo: number | null;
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
  readonly itemId: string;
  readonly subject?: {
    readonly code: string;
    readonly name: string;
  };
  readonly competencyElement?: string;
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

export type PrepareConfirmReferenceResult =
  | {
      readonly kind: 'ready';
      readonly exerciseKey: string;
      readonly exerciseLabel: string;
      readonly subjectCode?: string;
      readonly subjectName?: string;
      readonly competencyElement?: string;
      readonly statementLatex?: string;
      readonly currentSolutionStorageKey?: string | null;
      readonly currentSolutionSha256?: string | null;
    }
  | { readonly kind: 'replay' }
  | { readonly kind: 'stale'; readonly versionId: string }
  | {
      readonly kind:
        | 'missing'
        | 'unavailable'
        | 'key_reused'
        | 'grouping_exercise';
    };

export type CommitConfirmReferenceResult =
  | { readonly kind: 'confirmed' }
  | { readonly kind: 'replay' }
  | { readonly kind: 'stale'; readonly versionId: string }
  | { readonly kind: 'object_expired' }
  | { readonly kind: 'report_pending' }
  | {
      readonly kind:
        | 'missing'
        | 'unavailable'
        | 'key_reused'
        | 'grouping_exercise';
    };

export type ConfirmReferenceResult =
  | { readonly kind: 'confirmed'; readonly exam: ExamDetail }
  | { readonly kind: 'stale'; readonly versionId: string }
  | { readonly kind: 'missing' | 'unavailable' | 'report_pending' | 'key_reused' | 'grouping_exercise' };

export type ExamEvent =
  | { readonly tipo: 'referencia'; readonly examenId: string; readonly cambio: 'estado' | 'version' }
  | { readonly tipo: 'cuadernillo'; readonly examenId: string; readonly cuadernilloId: string;
      readonly cambio: 'recepcion' | 'avance' | 'estado' | 'informe' };

export interface ExamsRepositoryPort {
  requireCurrentTerm(scope: { sectionId: string } | { examId: string }): Promise<void>;
  isExamOwner(teacherId: string, sectionId: string, examId: string): Promise<boolean>;
  subscribeExamEvents(
    examId: string,
    onEvent: (event: ExamEvent) => void,
    onDisconnect?: () => void,
  ): Promise<() => void>;
  prepareReferenceConfirmation(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly exerciseId: string;
    readonly baseVersionId: string;
    readonly key: string;
    readonly fingerprint: string;
    readonly hasCriterion: boolean;
  }): Promise<PrepareConfirmReferenceResult>;
  commitReferenceConfirmation(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly exerciseId: string;
    readonly baseVersionId: string;
    readonly newVersionId: string;
    readonly solutionObjectId: string;
    readonly normalizedStatementLatex?: string;
    readonly key: string;
    readonly fingerprint: string;
    readonly criterion?: ResultCriterion | null;
    readonly nowIso: string;
  }): Promise<CommitConfirmReferenceResult>;
  previewWeightImpact(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<WeightImpactPreview | null>;
  isSectionOwner(teacherId: string, sectionId: string): Promise<boolean>;
  itemBelongsToSection(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): Promise<boolean>;
  listExamsBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<ExamSummary[] | null>;
  getExamDetailRecord(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StoredExamDetailRecord | null>;
  getStatementMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StatementDownloadMetadata | null>;
  findIdempotencyExam(
    teacherId: string,
    idempotencyKey: string,
  ): Promise<ExamIdempotencyHit | null>;
  registerPendingObject(input: RegisterPendingObjectInput): Promise<void>;
  registerPendingObjectsBatch(
    inputs: readonly RegisterPendingObjectInput[],
  ): Promise<void>;
  scheduleUnconfirmedObjectCleanup(
    objectId: string,
    nowIso: string,
  ): Promise<void>;
  markObjectDeleted(
    objectId: string,
    expectedReconciliationAt?: string,
  ): Promise<void>;
  confirmExamWithJob(
    input: ConfirmExamWithJobInput,
  ): Promise<ConfirmExamWithJobResult>;
  requestRetryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
    nowIso: string,
  ): Promise<RequestRetryResult>;
  claimNextReferenceJob(
    nowIso: string,
    leaseSeconds: number,
  ): Promise<ClaimedReferenceJob | null>;
  renewJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): Promise<boolean>;
  completeReferenceJob(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly itemId: string;
    readonly referenceId: string;
    readonly modelo: string;
    readonly ejercicios: readonly PreparedSolvedExerciseRecord[];
    readonly nowIso: string;
  }): Promise<boolean>;
  markReferenceJobIncomplete(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly mensaje: string;
    readonly nowIso: string;
  }): Promise<boolean>;
  markReferenceJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
  }): Promise<boolean>;
  claimPendingObjectsForCleanup(
    cutoffIso: string,
    nowIso: string,
    limit: number,
  ): Promise<ReconcilablePendingObject[]>;
}
