import type { Readable } from 'node:stream';
import type { BookletStatus } from '../../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceEntry } from '../../../exams/application/types/exams.types.js';

import type {
  BookletIssue,
  Phase1Observation,
  ResultAssessment,
  TranscribedStep,
} from '../../../verification-harness/domain/booklet-evaluation.types.js';

export {
  MAX_ASSESSMENT_REASON_LENGTH,
  RESULT_ASSESSMENT_STATUSES,
  type BookletIssue,
  type Phase1Observation,
  type ResultAssessment,
  type ResultAssessmentItem,
  type StepRegion,
  type TranscribedStep,
} from '../../../verification-harness/domain/booklet-evaluation.types.js';

export const BOOKLET_IDEMPOTENCY_OPERATION = 'RECIBIR_CUADERNILLO';
export const PROCESS_BOOKLET_JOB_TYPE = 'PROCESAR_CUADERNILLO';

export class BookletRemovalConflictError extends Error {
  constructor() {
    super('La resolución cambió, está en proceso o tiene una revisión docente. Actualiza la lista.');
  }
}

export interface BookletSummary {
  readonly puedeEliminar?: boolean;
  readonly id: string;
  readonly inscripcionId: string;
  readonly version: number;
  readonly estado: BookletStatus;
  readonly actualizadoEn: string;
}

export interface ReceivedPage {
  readonly numero: number;
  readonly tipo: PageMimeType;
}

export interface ComparedReference {
  readonly referenceVersionId: string;
  readonly bookletVersion: number;
  readonly exercises: readonly ReferenceEntry[];
}

export interface BookletDetail extends BookletSummary {
  readonly puedeCorregir: boolean;
  readonly paginas: readonly ReceivedPage[];
  readonly transcripcion: readonly TranscribedStep[];
  readonly observaciones: readonly Phase1Observation[];
  readonly comparedReference: ComparedReference | null;
  readonly hojasCompletas: boolean;
  readonly valoracionPorResultado: ResultAssessment | null;
  readonly puntajeEstimado: number | null;
  readonly puntajeMaximo: number | null;
  readonly incidencia: readonly BookletIssue[];
  readonly informeDisponible: boolean;
}

export interface PageDownloadMetadata {
  readonly storageKey: string;
  readonly mimeType: PageMimeType;
  readonly sizeBytes: number;
}

export interface PageDownload {
  readonly stream: Readable;
  readonly mimeType: PageMimeType;
  readonly contentLength?: number;
}

export interface PageFileInput {
  readonly filePath: string;
  readonly declaredMimeType: string | undefined;
}

export interface ReceiveBookletInput {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly examId: string;
  readonly idempotencyKey: string;
  readonly enrollmentId: string;
  readonly completePages?: boolean;
  readonly pages: readonly PageFileInput[];
}

export class BookletNotFoundError extends Error {
  constructor(
    message: string = 'El recurso solicitado no existe o no pertenece al docente autenticado.',
  ) {
    super(message);
    this.name = 'BookletNotFoundError';
  }
}

export class InvalidBookletRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidBookletRequestError';
  }
}

export class BookletIdempotencyKeyReusedError extends Error {
  constructor(
    message: string = 'La clave Idempotency-Key ya fue utilizada con otro contenido o contexto.',
  ) {
    super(message);
    this.name = 'BookletIdempotencyKeyReusedError';
  }
}

export class BookletRetryUnavailableError extends Error {
  constructor(
    message: string = 'La resolución no admite reintentos en su estado actual o agotó el límite configurado.',
  ) {
    super(message);
    this.name = 'BookletRetryUnavailableError';
  }
}

export class BookletExamCycleClosedError extends Error {
  constructor(
    message: string = 'El enunciado no admite nuevas entregas porque su ciclo no está abierto.',
  ) {
    super(message);
    this.name = 'BookletExamCycleClosedError';
  }
}

export class BookletFileTooLargeError extends Error {
  constructor(
    message: string = 'El lote de paginas supera los limites permitidos (hasta 10 fotos, 8 MiB por foto y 48 MiB en total).',
  ) {
    super(message);
    this.name = 'BookletFileTooLargeError';
  }
}

export class InvalidBookletFileTypeError extends Error {
  constructor(
    message: string = 'Solo se admiten imagenes JPG o PNG cuya firma binaria coincida con el tipo declarado.',
  ) {
    super(message);
    this.name = 'InvalidBookletFileTypeError';
  }
}

export class BookletDependencyUnavailableError extends Error {
  constructor(
    message: string = 'Dependencia temporalmente indisponible. Intente nuevamente.',
  ) {
    super(message);
    this.name = 'BookletDependencyUnavailableError';
  }
}

export interface ReadingCorrection {
  readonly actualizadoEnBase: string;
  readonly lectura?: { readonly pasoId: string; readonly latex: string };
  readonly puntaje?: {
    readonly ejercicioId: string;
    readonly puntos: number;
    readonly comentarioDocente?: string;
  };
}
export class ReadingConflictError extends Error {
  constructor() {
    super('La resolución cambió o ya no admite correcciones. Actualiza la vista antes de editar.');
  }
}
