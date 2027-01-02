import { combineObservations } from '../domain/pipeline-evidence.js';
import { reviewFeedback } from '../domain/review-feedback.js';
import {
  coveredPartition,
  planBookletFamilyPartitions,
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
  validatePartitionComparison,
} from './pipeline-validation.js';
import { assessBookletResults } from './result-assessment.js';

export const DEFAULT_COMPARISON_CONCURRENCY = 2;

export interface CompareBookletResultsInput extends ComparisonInput {
  readonly referenceId: string;
  readonly version: number;
  readonly maximumScore: number | null;
  readonly targetExerciseId?: string;
  readonly requireRubricCoverage?: boolean;
  readonly concurrency?: number;
  readonly shouldStop?: () => boolean;
}

function buildPartitionComparisonInput(
  partition: ExerciseFamilyPartition<ReferenceEntry>,
  shared: Pick<ComparisonInput, 'subject' | 'completePages' | 'signal'>,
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
    ...(shared.signal ? { signal: shared.signal } : {}),
  };
}

async function runBoundedPartitions<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  isCancelled: () => boolean,
  workerFn: (item: TInput) => Promise<TOutput>,
): Promise<{ readonly evaluations: readonly TOutput[]; readonly cancelled: boolean }> {
  if (items.length === 0) {
    return { evaluations: [], cancelled: isCancelled() };
  }
  if (isCancelled()) {
    return { evaluations: [], cancelled: true };
  }

  const results: Array<TOutput | undefined> = Array.from({
    length: items.length,
  });
  let nextIndex = 0;
  let stopped = false;
  let firstFailure: { error: unknown } | undefined;

  const consume = async () => {
    while (firstFailure === undefined) {
      if (isCancelled()) {
        stopped = true;
        return;
      }
      const current = nextIndex;
      if (current >= items.length) {
        return;
      }
      nextIndex += 1;
      try {
        results[current] = await workerFn(items[current]!);
      } catch (error) {
        if (isCancelled()) {
          stopped = true;
          return;
        }
        firstFailure ??= { error };
      }
    }
  };

  const slotCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: slotCount }, consume));
  if (isCancelled()) {
    stopped = true;
  }
  if (firstFailure !== undefined && !stopped) {
    throw firstFailure.error;
  }

  return {
    evaluations: results.filter((entry): entry is TOutput => entry !== undefined),
    cancelled: stopped,
  };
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
    requireRubricCoverage = false,
    concurrency = DEFAULT_COMPARISON_CONCURRENCY,
    shouldStop,
    signal,
  } = input;

  const isCancelled = () => Boolean(shouldStop?.() || signal?.aborted);

  const plan = planBookletFamilyPartitions({
    referenceEntries,
    transcription,
    ...(rubric !== undefined ? { rubric } : {}),
    ...(targetExerciseId !== undefined ? { targetExerciseId } : {}),
  });

  const enforceRubricCoverage = requireRubricCoverage || rubric !== undefined;
  const uncoveredExerciseIds = new Set<string>();
  if (enforceRubricCoverage) {
    for (const partition of plan.partitions) {
      for (const scoreable of partition.scoreableEntries) {
        if (!partition.coveredLabels.has(scoreable.ejercicio)) {
          uncoveredExerciseIds.add(scoreable.ejercicioId);
        }
      }
    }
  }

  const effectiveOwnedSteps = plan.resolvedSteps;
  const effectiveReference =
    targetExerciseId !== undefined && plan.partitions[0]
      ? plan.partitions[0].referenceEntries
      : referenceEntries;
  const effectiveMaximum =
    targetExerciseId !== undefined && plan.partitions[0]
      ? (plan.partitions[0].scoreableEntries[0]?.criterioResultado
          ?.puntajeMaximo ?? null)
      : maximumScore;

  const assessmentInput = {
    reference: effectiveReference,
    resolvedSteps: effectiveOwnedSteps,
    uncoveredExerciseIds,
    referenceId,
    version,
    maximum: effectiveMaximum,
    completePages,
  };
  const cancelledResult = (): ScoredComparisonResult => ({
    model: null,
    observations: [],
    resolvedSteps: effectiveOwnedSteps,
    estimatedScore: null,
    assessment: assessBookletResults({ ...assessmentInput, verdicts: [] }).assessment,
    cancelled: true,
  });
  if (isCancelled()) return cancelledResult();

  const eligible = enforceRubricCoverage
    ? plan.partitions.filter(partition => partition.rubricCoverage === 'COVERED').map(coveredPartition)
    : plan.partitions;
  const evaluablePartitions = eligible.filter(partition => partition.hasLegibleSteps);

  const { evaluations: partitionEvaluations, cancelled } =
    await runBoundedPartitions(
      evaluablePartitions,
      concurrency,
      isCancelled,
      async (partition): Promise<ComparisonResult> => {
        const response = await comparator.compare(
          buildPartitionComparisonInput(partition, {
            subject,
            completePages,
            signal,
          }),
        );
        if (!response) {
          throw new InvalidBookletResultError();
        }
        return validatePartitionComparison(response, partition);
      },
    );

  if (cancelled) return cancelledResult();

  const resolvedModel =
    partitionEvaluations
      .map((evaluation) => evaluation.model.trim())
      .find((name) => name.length > 0) ?? null;

  const combinedVerdicts: ModelItemVerdict[] = [];
  const combinedModelObservations: Phase1Observation[] = [];
  for (const evaluation of partitionEvaluations) {
    combinedVerdicts.push(...evaluation.verdicts);
    combinedModelObservations.push(...evaluation.observations);
  }

  const observations = combineObservations(effectiveOwnedSteps, combinedModelObservations);

  const { assessment, total } = assessBookletResults({
    ...assessmentInput,
    verdicts: combinedVerdicts,
    observations,
  });

  return {
    resolvedSteps: effectiveOwnedSteps,
    model: resolvedModel,
    observations: reviewFeedback(observations, effectiveOwnedSteps, assessment, referenceEntries),
    estimatedScore: total,
    assessment,
  };
}
