import {
  partitionBookletByExerciseFamily,
  type ExerciseFamilyPartition,
} from '../domain/exercise-partitioner.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import type { Phase1Observation } from '../domain/booklet-evaluation.types.js';
import {
  InvalidBookletResultError,
  type BookletComparator,
  type ComparisonInput,
  type ComparisonResult,
  type ModelItemVerdict,
  type ScoredComparisonResult,
} from './ports/verification.port.js';
import {
  uncertainReadingObservations,
  validateComparison,
} from './pipeline-validation.js';
import { assessBookletResults } from './result-assessment.js';

export const DEFAULT_COMPARISON_CONCURRENCY = 2;

export interface CompareBookletResultsInput extends ComparisonInput {
  readonly referenceId: string;
  readonly version: number;
  readonly maximumScore: number | null;
  readonly targetExerciseId?: string;
  readonly concurrency?: number;
  readonly shouldStop?: () => boolean;
}

function buildPartitionComparisonInput(
  partition: ExerciseFamilyPartition<ReferenceEntry>,
  shared: Pick<ComparisonInput, 'subject' | 'completePages'>,
): ComparisonInput {
  return {
    ...(shared.subject ? { subject: shared.subject } : {}),
    ...(partition.rubric.length > 0 ? { rubric: partition.rubric } : {}),
    ...(partition.competencyElements.length > 0
      ? { competencyElements: partition.competencyElements }
      : {}),
    ...(partition.parentPrompt ? { parentPrompt: partition.parentPrompt } : {}),
    referenceEntries: partition.referenceEntries,
    transcription: partition.transcription,
    completePages: shared.completePages,
  };
}

async function runBoundedPartitions<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  shouldStop: (() => boolean) | undefined,
  workerFn: (item: TInput) => Promise<TOutput>,
): Promise<TOutput[]> {
  if (items.length === 0) {
    return [];
  }
  const results: Array<TOutput | undefined> = Array.from({
    length: items.length,
  });
  let nextIndex = 0;
  let firstFailure: { error: unknown } | undefined;

  const consume = async () => {
    while (firstFailure === undefined) {
      const current = nextIndex;
      if (current >= items.length) {
        return;
      }
      if (current > 0 && shouldStop?.()) {
        return;
      }
      nextIndex += 1;
      try {
        results[current] = await workerFn(items[current]!);
      } catch (error) {
        firstFailure ??= { error };
      }
    }
  };

  const slotCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: slotCount }, consume));
  if (firstFailure !== undefined) {
    throw firstFailure.error;
  }
  return results.filter((entry): entry is TOutput => entry !== undefined);
}

export async function compareBookletResults(
  comparator: BookletComparator,
  input: CompareBookletResultsInput,
): Promise<ScoredComparisonResult> {
  const {
    subject,
    referenceEntries,
    transcription,
    completePages,
    rubric,
    referenceId,
    version,
    maximumScore,
    targetExerciseId,
    concurrency = DEFAULT_COMPARISON_CONCURRENCY,
    shouldStop,
  } = input;

  const partitions = partitionBookletByExerciseFamily({
    referenceEntries,
    transcription,
    ...(rubric ? { rubric } : {}),
    ...(targetExerciseId !== undefined ? { targetExerciseId } : {}),
  });

  const legiblePartitions = partitions.filter(
    (partition) => partition.hasLegibleSteps,
  );

  const partitionEvaluations = await runBoundedPartitions(
    legiblePartitions,
    concurrency,
    shouldStop,
    async (partition): Promise<ComparisonResult> => {
      const response = await comparator.compare(
        buildPartitionComparisonInput(partition, { subject, completePages }),
      );
      if (!response) {
        throw new InvalidBookletResultError();
      }
      validateComparison(response, partition.transcription);
      return response;
    },
  );

  const resolvedModel =
    partitionEvaluations
      .map((evaluation) => evaluation.model.trim())
      .find((name) => name.length > 0) ?? null;

  const combinedVerdicts: ModelItemVerdict[] = [];
  const combinedRawObservations: Phase1Observation[] = [];
  for (const evaluation of partitionEvaluations) {
    combinedVerdicts.push(...evaluation.verdicts);
    combinedRawObservations.push(...evaluation.observations);
  }

  const effectiveTranscription =
    targetExerciseId !== undefined && partitions[0]
      ? partitions[0].transcription
      : transcription;
  const effectiveReference =
    targetExerciseId !== undefined && partitions[0]
      ? partitions[0].referenceEntries
      : referenceEntries;
  const effectiveMaximum =
    targetExerciseId !== undefined && partitions[0]
      ? (partitions[0].scoreableEntries[0]?.criterioResultado?.puntajeMaximo ??
        null)
      : maximumScore;

  const observations =
    resolvedModel !== null
      ? validateComparison(
          { model: resolvedModel, observations: combinedRawObservations },
          effectiveTranscription,
        ).observations
      : uncertainReadingObservations(effectiveTranscription);

  const { assessment, total } = assessBookletResults({
    reference: effectiveReference,
    transcription: effectiveTranscription,
    verdicts: combinedVerdicts,
    referenceId,
    version,
    maximum: effectiveMaximum,
    completePages,
  });

  return {
    model: resolvedModel,
    observations,
    assessment,
    estimatedScore: total,
  };
}
