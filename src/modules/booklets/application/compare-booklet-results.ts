import type {
  BookletComparator,
  ComparisonInput,
  ScoredComparisonResult,
} from './ports/booklet-pipeline.port.js';
import { validateComparison } from './pipeline-validation.js';
import { assessBookletResults } from './result-assessment.js';

interface CompareBookletResultsInput extends ComparisonInput {
  readonly referenceId: string;
  readonly version: number;
  readonly maximumScore: number | null;
}

export async function compareBookletResults(
  comparator: BookletComparator,
  { referenceEntries, transcription, completePages, referenceId, version, maximumScore }: CompareBookletResultsInput,
): Promise<ScoredComparisonResult> {
  const evaluation = await comparator.compare({ referenceEntries, transcription, completePages });
  const { model, observations } = validateComparison(evaluation, transcription);
  const { assessment, total } = assessBookletResults({
    reference: referenceEntries,
    transcription,
    verdicts: evaluation.verdicts,
    referenceId,
    version,
    maximum: maximumScore,
    completePages,
  });
  return { model, observations, assessment, estimatedScore: total };
}
