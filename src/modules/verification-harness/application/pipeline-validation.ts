import { anchorComparisonObservations, isBoundedText, normalizeReadingStep } from '../domain/pipeline-evidence.js';
import {
  InvalidBookletResultError,
  type ComparisonResult,
  type PageTranscription,
} from './ports/verification.port.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';

export {
  UNCERTAIN_READING_MESSAGE,
  uncertainReadingIssue,
  uncertainReadingObservations,
} from '../domain/pipeline-evidence.js';

export function validatePage(result: {
  model: string;
  steps: unknown;
}): PageTranscription {
  if (!isBoundedText(result.model, 180) || !Array.isArray(result.steps)) {
    throw new InvalidBookletResultError();
  }
  const steps = (result.steps as unknown[]).map((input) => {
    if (input === null || typeof input !== 'object') throw new InvalidBookletResultError();
    const { ejercicio, latex, lectura, marcaCierre, region } = input as Record<string, unknown>;
    const step = normalizeReadingStep({ ejercicio, latex, lectura, marcaCierre, region });
    if (!step) throw new InvalidBookletResultError();
    return step;
  });
  return { model: result.model.trim(), steps };
}

export function validateComparison(
  result: Pick<ComparisonResult, 'model' | 'observations'>,
  transcription: readonly TranscribedStep[],
): Pick<ComparisonResult, 'model' | 'observations'> {
  if (!isBoundedText(result.model, 180) || !Array.isArray(result.observations)) {
    throw new InvalidBookletResultError();
  }
  return {
    model: result.model.trim(),
    observations: anchorComparisonObservations(transcription, result.observations),
  };
}
