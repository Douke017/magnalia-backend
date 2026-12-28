import type {
  GenerateReportPdfInput,
  GenerateReportPdfOutput,
} from '../../../reports/application/ports/report-pdf-generator.port.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceEntry } from '../../../exams/application/types/exams.types.js';
import type {
  Phase1Observation,
  ResultAssessment,
  ResultAssessmentItem,
  TranscribedStep,
} from '../types/booklets.types.js';
import type { ClaimedBookletJob } from './booklets-repository.port.js';

export const BOOKLET_TRANSCRIBER = Symbol('BOOKLET_TRANSCRIBER');
export const BOOKLET_COMPARATOR = Symbol('BOOKLET_COMPARATOR');
export const BOOKLET_PIPELINE_REPOSITORY = Symbol(
  'BOOKLET_PIPELINE_REPOSITORY',
);
export const BOOKLET_REPORT_STORAGE = Symbol(
  'BOOKLET_REPORT_STORAGE',
);

export type BookletStage =
  'TRANSCRIBIENDO' | 'COMPARANDO' | 'GENERANDO_PDF';

export type PageStep = Pick<
  TranscribedStep,
  'ejercicio' | 'latex' | 'lectura' | 'marcaCierre'
>;

export interface PageTranscription {
  readonly model: string;
  readonly steps: readonly PageStep[];
}

export interface BookletTranscriber {
  transcribe(input: {
    readonly bytes: Buffer;
    readonly mimeType: PageMimeType;
  }): Promise<{ readonly model: string; readonly steps: unknown }>;
}

export interface ModelItemVerdict {
  readonly ejercicioId: string;
  readonly estado: ResultAssessmentItem['estado'];
  readonly motivo: string;
  readonly resultadoLeido: string | null;
  readonly evidencia: {
    readonly pagina: number;
    readonly paso: number;
    readonly ejercicio?: string;
  } | null;
}

export interface ComparisonInput {
  readonly rubric?: readonly {
    nombre: string;
    descripcion: string;
    ejercicios?: readonly string[];
  }[];
  readonly referenceEntries: readonly ReferenceEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly completePages: boolean;
}

export interface ComparisonResult {
  readonly model: string;
  readonly observations: readonly Phase1Observation[];
  readonly verdicts: readonly ModelItemVerdict[];
}

export interface ScoredComparisonResult {
  readonly model: string | null;
  readonly observations: readonly Phase1Observation[];
  readonly estimatedScore: number | null;
  readonly assessment: ResultAssessment;
}

export interface BookletComparator {
  compare(input: ComparisonInput): Promise<ComparisonResult>;
}

export interface BookletReportStorage {
  storeTemporaryReport(
    bookletId: string,
    result: GenerateReportPdfOutput,
  ): Promise<string>;
}

export interface PageTranscriptionArtifactReservation {
  readonly objectId: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly nowIso: string;
  readonly expiresAtIso: string;
}

export interface BookletPipelineRepository {
  pendingPages(bookletId: string): Promise<number[]>;
  reservePageTranscriptionObject?(
    reservation: PageTranscriptionArtifactReservation,
  ): Promise<void>;
  saveCheckpoint(
    lease: ClaimedBookletJob,
    page: number,
    result: PageTranscription,
    nowIso: string,
    objectId?: string,
  ): Promise<boolean>;
  getInput(bookletId: string): Promise<{
    rubric?: ComparisonInput['rubric'];
    referenceId: string;
    completePages: boolean;
    referenceEntries: readonly ReferenceEntry[];
    report: GenerateReportPdfInput;
  }>;
  finalizeComparison(
    lease: ClaimedBookletJob,
    referenceId: string,
    result: ScoredComparisonResult,
    uncertainReading: boolean,
    nowIso: string,
  ): Promise<boolean>;
  finalizeReport(
    lease: ClaimedBookletJob,
    objectId: string,
    uncertainReading: boolean,
    nowIso: string,
  ): Promise<boolean>;
}

export class InvalidBookletResultError extends Error {}
