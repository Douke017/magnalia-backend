import {
  InvalidBookletResultError,
  type BookletComparator,
  type ComparisonInput,
  type ScoredComparisonResult,
} from './ports/booklet-pipeline.port.js';
import { uncertainReadingObservations, validateComparison } from './pipeline-validation.js';
import { assessBookletResults } from './result-assessment.js';

interface CompareBookletResultsInput extends ComparisonInput {
  readonly referenceId: string;
  readonly version: number;
  readonly maximumScore: number | null;
}

export async function compareBookletResults(
  comparator: BookletComparator,
  { referenceEntries, transcription, completePages, rubric, referenceId, version, maximumScore }: CompareBookletResultsInput,
): Promise<ScoredComparisonResult> {
  // A successful reading with no legible steps still needs a reviewable row
  // for every exercise. A failed reading never reaches this stage.
  const hasLegibleSteps = transcription.some(step => step.lectura === 'LEGIBLE');
  const evaluation = hasLegibleSteps
    ? await comparator.compare({ referenceEntries, transcription, completePages, ...(rubric?.length ? { rubric } : {}) })
    : null;
  if (hasLegibleSteps && !evaluation) throw new InvalidBookletResultError();
  const { model, observations } = evaluation
    ? validateComparison(evaluation, transcription)
    : { model: null, observations: uncertainReadingObservations(transcription) };
  const { assessment, total } = assessBookletResults({
    reference: referenceEntries,
    transcription,
    verdicts: evaluation?.verdicts ?? [],
    referenceId,
    version,
    maximum: maximumScore,
    completePages,
  });
  return { model, observations, assessment, estimatedScore: total };
}
