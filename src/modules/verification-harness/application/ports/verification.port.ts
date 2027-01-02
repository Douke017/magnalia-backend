import type { OwnershipResolvedStep } from '../../domain/step-ownership.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceEntry } from '../../../exams/application/types/exams.types.js';
import type {
  AcademicSubjectContext,
  Phase1Observation,
  ResultAssessment,
  ResultAssessmentItem,
  RubricRuleDescriptor,
  TranscribedStep,
} from '../../domain/booklet-evaluation.types.js';

export type PageStep = Pick<
  TranscribedStep,
  'ejercicio' | 'latex' | 'lectura' | 'marcaCierre' | 'region'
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
  readonly subject?: AcademicSubjectContext;
  readonly rubric?: readonly RubricRuleDescriptor[];
  readonly competencyElements?: readonly string[];
  readonly parentPrompt?: string;
  readonly referenceEntries: readonly ReferenceEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly completePages: boolean;
  readonly signal?: AbortSignal;
}

export interface ComparisonResult {
  readonly model: string;
  readonly observations: readonly Phase1Observation[];
  readonly verdicts: readonly ModelItemVerdict[];
}

export interface ScoredComparisonResult {
  readonly resolvedSteps: readonly OwnershipResolvedStep[];
  readonly model: string | null;
  readonly observations: readonly Phase1Observation[];
  readonly estimatedScore: number | null;
  readonly assessment: ResultAssessment;
  readonly cancelled?: boolean;
}

export interface BookletComparator {
  compare(input: ComparisonInput): Promise<ComparisonResult>;
}

export class InvalidBookletResultError extends Error {}
