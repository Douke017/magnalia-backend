import type {
  BookletIssue,
  Phase1Observation,
  ResultAssessment,
  TranscribedStep,
} from '../../../booklets/application/types/booklets.types.js';
import type { ReferenceExercise } from '../../../exams/application/types/exams.types.js';

export const REPORT_PDF_GENERATOR_PORT = Symbol('REPORT_PDF_GENERATOR_PORT');

export interface GenerateReportPdfInput {
  readonly bookletId: string;
  readonly version: number;
  readonly section: {
    readonly subjectCode: string;
    readonly subjectName: string;
    readonly termPeriod: string;
    readonly designation: string;
  };
  readonly exam: {
    readonly title: string;
    readonly maximumScore: number | null;
  };
  readonly student: {
    readonly name: string;
    readonly email: string;
  };
  readonly reference: readonly ReferenceExercise[];
  readonly transcription: readonly TranscribedStep[];
  readonly observations: readonly Phase1Observation[];
  readonly estimatedScore: number | null;
  readonly assessment?: ResultAssessment | null;
  readonly referenceVersion?: string;
  readonly issues: readonly BookletIssue[];
}

export interface GenerateReportPdfOutput {
  readonly pdfBytes: Buffer;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ReportPdfGeneratorPort {
  generate(input: GenerateReportPdfInput): Promise<GenerateReportPdfOutput>;
}

export class ReportCompilationError extends Error {
  constructor() {
    super('No se pudo compilar el informe de revisión docente.');
    this.name = 'ReportCompilationError';
  }
}
