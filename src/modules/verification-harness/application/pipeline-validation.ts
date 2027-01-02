import type { ExerciseFamilyPartition } from '../domain/exercise-partitioner.js';
import {
  anchorComparisonObservations,
  anchorModelObservations,
  automaticTranscriptionObservations,
  isBoundedText,
  normalizeReadingStep,
  UNCERTAIN_READING_MESSAGE,
  uncertainReadingIssue,
  uncertainReadingObservations,
} from '../domain/pipeline-evidence.js';
import { resolveParentKeysForReference } from '../domain/step-ownership.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';
import {
  InvalidBookletResultError,
  type ComparisonResult,
  type ModelItemVerdict,
  type PageTranscription,
} from './ports/verification.port.js';

export {
  automaticTranscriptionObservations,
  UNCERTAIN_READING_MESSAGE,
  uncertainReadingIssue,
  uncertainReadingObservations,
};

export function validatePage(result: {
  model: string;
  steps: unknown;
}): PageTranscription {
  if (!isBoundedText(result.model, 180) || !Array.isArray(result.steps)) {
    throw new InvalidBookletResultError();
  }
  const steps = (result.steps as unknown[]).map((input) => {
    if (input === null || typeof input !== 'object') {
      throw new InvalidBookletResultError();
    }
    const { ejercicio, latex, lectura, marcaCierre, region } = input as Record<
      string,
      unknown
    >;
    const step = normalizeReadingStep({
      ejercicio,
      latex,
      lectura,
      marcaCierre,
      region,
    });
    if (!step) {
      throw new InvalidBookletResultError();
    }
    return step;
  });
  return { model: result.model.trim(), steps };
}

export function validateComparison(
  result: Pick<ComparisonResult, 'model' | 'observations'>,
  transcription: readonly TranscribedStep[],
  referenceKeys: readonly string[] = [],
): Pick<ComparisonResult, 'model' | 'observations'> {
  if (
    !isBoundedText(result.model, 180) ||
    !Array.isArray(result.observations)
  ) {
    throw new InvalidBookletResultError();
  }
  return {
    model: result.model.trim(),
    observations: anchorComparisonObservations(
      transcription,
      result.observations,
      referenceKeys,
    ),
  };
}

export function validatePartitionComparison(
  result: ComparisonResult,
  partition: ExerciseFamilyPartition,
): ComparisonResult {
  if (
    !isBoundedText(result.model, 180) ||
    !Array.isArray(result.observations) ||
    !Array.isArray(result.verdicts)
  ) {
    throw new InvalidBookletResultError();
  }

  const allowedScoreableIds = new Set(
    partition.scoreableEntries.map((entry) => entry.ejercicioId),
  );
  const parentKeys = resolveParentKeysForReference(partition.referenceEntries);
  const partitionReferenceKeys = [
    ...new Set([
      ...partition.referenceEntries.map((entry) => entry.claveEjercicio),
      ...parentKeys,
    ]),
  ];

  const scopedVerdicts: ModelItemVerdict[] = result.verdicts.filter(
    (verdict): verdict is ModelItemVerdict =>
      Boolean(verdict) &&
      typeof verdict.ejercicioId === 'string' &&
      allowedScoreableIds.has(verdict.ejercicioId),
  );

  const scopedModelObservations = anchorModelObservations(
    partition.ownedSteps,
    result.observations,
    partitionReferenceKeys,
  );

  return {
    model: result.model.trim(),
    verdicts: scopedVerdicts,
    observations: scopedModelObservations,
  };
}
