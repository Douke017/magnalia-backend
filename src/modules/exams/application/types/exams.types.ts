import type {
  ProcessingIssueCode,
  ReferenceStatus,
} from '../../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../../common/validation/file-magic.js';

export const EXAM_IDEMPOTENCY_OPERATION = 'EXAMEN';
export const EXAM_REFERENCE_JOB_TYPE = 'REFERENCIA_EXAMEN';

export interface ReferenceStep {
  readonly numero: number;
  readonly latex: string;
}

export interface ReferenceExercise {
  readonly ejercicio: string;
  readonly pasos: readonly ReferenceStep[];
  readonly criterioResultado?: ResultCriterion | null;
}

export interface ReferenceEntry extends ReferenceExercise {
  readonly ejercicioId: string;
  readonly claveEjercicio: string;
  readonly clavePadre: string | null;
  readonly criterioResultado: ResultCriterion | null;
}

export type ResultTarget =
  | { readonly tipo: 'VALOR' }
  | { readonly tipo: 'VARIABLE'; readonly nombre: string }
  | { readonly tipo: 'FUNCION'; readonly nombre: string; readonly argumento: string }
  | ExtendedResultTarget;

export type ExtendedResultTarget =
  | { readonly tipo: 'EXPONENCIAL' }
  | { readonly tipo: 'FUNCION_DOMINIO'; readonly expresion: string; readonly variable: string }
  | { readonly tipo: 'ASIGNACIONES'; readonly nombres: readonly string[] }
  | { readonly tipo: 'DEMOSTRACION'; readonly valorEnunciado: string };

export interface ResultCriterion {
  readonly objetivo: ResultTarget;
  readonly resultadoEsperado: string;
  readonly puntajeMaximo: number | null;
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
  readonly actualizadoEn: string;
}

export interface ExamDetail extends ExamSummary {
  readonly referenciaVersion: string | null;
  readonly referencia: readonly ReferenceEntry[];
  readonly incidencia: readonly ProcessingIssue[];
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
    message = 'El estado actual del examen no admite reintentar la referencia.',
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
