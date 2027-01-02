import type {
  GenerateReportPdfInput,
  GenerateReportPdfOutput,
} from '../../../reports/application/ports/report-pdf-generator.port.js';
import type { ReferenceEntry } from '../../../exams/application/types/exams.types.js';
import type {
  ComparisonInput,
  PageTranscription,
  ScoredComparisonResult,
} from '../../../verification-harness/application/ports/verification.port.js';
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

export interface SelectiveRevalidationTarget {
  readonly stepId: string;
  readonly exerciseId: string;
  readonly pageNumber: number;
  readonly pageOrder: number;
}

export interface BookletReportReader {
  getReportInput(bookletId: string): Promise<{
    referenceEntries: readonly ReferenceEntry[];
    report: GenerateReportPdfInput;
  }>;
}

export interface BookletPipelineRepository extends BookletReportReader {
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
  getInput(bookletId: string, lease?: ClaimedBookletJob): Promise<{
    rubric?: ComparisonInput['rubric'];
    referenceId: string;
    completePages: boolean;
    referenceEntries: readonly ReferenceEntry[];
    selectiveTarget?: SelectiveRevalidationTarget;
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
