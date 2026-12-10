import type { ProcessingIssueCode } from '../../../../common/constants/app.constants.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import type {
  Phase1Observation,
  TranscribedStep,
} from '../types/booklets.types.js';

export const BOOKLET_STAGE_EXECUTOR_PORT = Symbol(
  'BOOKLET_STAGE_EXECUTOR_PORT',
);

export interface ExecutorPage {
  readonly number: number;
  readonly mimeType: PageMimeType;
  readonly bytes: Buffer;
}

export interface ExecuteBookletStageInput {
  readonly version: number;
  readonly pages: readonly ExecutorPage[];
}

export type BookletStageResult =
  | {
      readonly result: 'transcription_ready';
      readonly transcription: readonly TranscribedStep[];
    }
  | {
      readonly result: 'REQUIERE_REVISION';
      readonly code: ProcessingIssueCode;
      readonly message: string;
      readonly retryable?: boolean;
      readonly transcription?: readonly TranscribedStep[];
      readonly observations?: readonly Phase1Observation[];
    }
  | {
      readonly result: 'temporary_failure';
      readonly code?: ProcessingIssueCode;
      readonly message: string;
    };

export interface BookletStageExecutorPort {
  executeStage(
    input: ExecuteBookletStageInput,
  ): Promise<BookletStageResult>;
}
