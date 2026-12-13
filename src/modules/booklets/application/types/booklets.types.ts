import type { Readable } from 'node:stream';
import type {
  ObservationCategory,
  ProcessingIssueCode,
  BookletStatus,
  StepReading,
} from '../../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceEntry } from '../../../exams/application/types/exams.types.js';

export const BOOKLET_IDEMPOTENCY_OPERATION = 'RECIBIR_CUADERNILLO';
export const PROCESS_BOOKLET_JOB_TYPE = 'PROCESAR_CUADERNILLO';

export interface BookletSummary {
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

export interface TranscribedStep {
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly latex: string | null;
  readonly lectura: StepReading;
  readonly marcaCierre?: 'RESPUESTA' | 'INCONCLUSO' | 'LIMITE_VISIBLE';
}

export interface Phase1Observation {
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly categoria: ObservationCategory;
  readonly detalle: string;
}

export interface BookletIssue {
  readonly codigo: ProcessingIssueCode;
  readonly mensaje: string;
  readonly reintentable: boolean;
}

export interface ComparedReference {
  readonly referenceVersionId: string;
  readonly bookletVersion: number;
  readonly exercises: readonly ReferenceEntry[];
}

export interface BookletDetail extends BookletSummary {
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

export const RESULT_ASSESSMENT_STATUSES = ['CORRECTO', 'INCORRECTO', 'INCONCLUSO', 'PENDIENTE'] as const;

export interface ResultAssessmentItem {
  readonly ejercicioId: string;
  readonly ejercicio: string;
  readonly estado: typeof RESULT_ASSESSMENT_STATUSES[number];
  readonly motivo: string;
  readonly resultadoEsperado: string | null;
  readonly resultadoLeido: string | null;
  readonly puntajeMaximo: number | null;
  readonly puntos: number | null;
  readonly evidencia: { readonly pagina: number; readonly paso: number; readonly ejercicio?: string } | null;
}

export interface ResultAssessment {
  readonly referenciaVersion: string;
  readonly cuadernilloVersion: number;
  readonly puntajeMaximo: number | null;
  readonly items: readonly ResultAssessmentItem[];
  readonly subtotal: { readonly puntos: number; readonly puntajeMaximo: number } | null;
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
    message: string = 'El cuadernillo no admite reintentos en su estado actual o agoto el limite configurado.',
  ) {
    super(message);
    this.name = 'BookletRetryUnavailableError';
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
