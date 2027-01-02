import type {
  ProcessingIssueCode,
  ReferenceStatus,
} from '../../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceExercise } from '../../domain/reference-exercises.js';
import type { ResultCriterion } from '../../domain/result-criterion.js';

export type { ReferenceExercise, ReferenceStep } from '../../domain/reference-exercises.js';
export type { ResultCriterion } from '../../domain/result-criterion.js';

export const EXAM_IDEMPOTENCY_OPERATION = 'CREAR_EXAMEN';
export const EXAM_REFERENCE_JOB_TYPE = 'RESOLVER_REFERENCIA';

export type ExamCycleStatus = 'ABIERTO' | 'REABIERTO' | 'CERRADO';

export interface ReferenceEntry extends ReferenceExercise {
  readonly ejercicioId: string;
  readonly claveEjercicio: string;
  readonly clavePadre: string | null;
  readonly elementoCompetencia?: string;
  readonly criterioResultado: ResultCriterion | null;
}

export interface ProcessingIssue {
  readonly codigo: ProcessingIssueCode;
  readonly mensaje: string;
  readonly reintentable: boolean;
}

export interface ExamSummary {
  readonly id: string;
  readonly elementoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly estadoReferencia: ReferenceStatus;
  readonly estadoCiclo?: ExamCycleStatus;
  readonly actualizadoEn: string;
}

export interface ExamDetail extends ExamSummary {
  readonly referenciaVersion: string | null;
  readonly referencia: readonly ReferenceEntry[];
  readonly incidencia: readonly ProcessingIssue[];
}

export interface WeightImpactExamItem {
  readonly examenId: string;
  readonly titulo: string;
  readonly paraleloId: string;
  readonly designacion: string;
  readonly estadoCiclo: ExamCycleStatus;
  readonly puntajeTotal: number | null;
}

export interface WeightImpactPreview {
  readonly tipoCambio: 'PONDERACION_EXAMEN';
  readonly docenteMateriaId: string;
  readonly materia: {
    readonly codigo: string;
    readonly nombre: string;
  };
  readonly semestreVigente: {
    readonly id: string;
    readonly periodo: string;
  } | null;
  readonly afectados: readonly WeightImpactExamItem[];
  readonly excluidosCerrados: readonly WeightImpactExamItem[];
}

export interface StatementDownloadMetadata {
  readonly examId: string;
  readonly storageKey: string;
  readonly mimeType: StatementMimeType;
  readonly sizeBytes: number;
}

export class ExamNotFoundError extends Error {
  constructor(message = 'Recurso no encontrado.') {
    super(message);
    this.name = 'ExamNotFoundError';
  }
}

export class InvalidExamRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidExamRequestError';
  }
}

export class IdempotencyKeyReusedError extends Error {
  constructor(
    message = 'La clave de idempotencia ya fue utilizada con datos o ruta distintos.',
  ) {
    super(message);
    this.name = 'IdempotencyKeyReusedError';
  }
}

export class RetryUnavailableError extends Error {
  constructor(
    message = 'El estado actual del enunciado no permite volver a generar el solucionario.',
  ) {
    super(message);
    this.name = 'RetryUnavailableError';
  }
}

export class StatementFileTooLargeError extends Error {
  constructor(
    message = 'El archivo de enunciado supera el limite permitido de 16 MiB.',
  ) {
    super(message);
    this.name = 'StatementFileTooLargeError';
  }
}

export class InvalidStatementFileTypeError extends Error {
  constructor(
    message = 'El enunciado debe ser un archivo PDF, PNG o JPG valido.',
  ) {
    super(message);
    this.name = 'InvalidStatementFileTypeError';
  }
}

export class ExamDependencyUnavailableError extends Error {
  constructor(
    message = 'Una dependencia requerida no esta disponible temporalmente.',
  ) {
    super(message);
    this.name = 'ExamDependencyUnavailableError';
  }
}
