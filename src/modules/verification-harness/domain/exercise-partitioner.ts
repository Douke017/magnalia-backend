import {
  exerciseIdentity,
  exerciseKeyInReference,
} from '../../../common/validation/exercise-identity.js';
import type {
  PartitionReferenceEntry,
  ResultAssessmentItem,
  RubricRuleDescriptor,
  TranscribedStep,
} from './booklet-evaluation.types.js';
import { isUnidentifiedExerciseLabel } from './page-continuity-guard.js';
import {
  resolveApplicableRubricForFamily,
  type FamilyRubricCoverageState,
} from './rubric-applicability.js';
import {
  resolveParentKeysForReference,
  resolveTranscriptionOwnership,
  type OwnershipReferenceDescriptor,
  type OwnershipResolvedStep,
} from './step-ownership.js';

export interface ExerciseFamilyPartition<
  TEntry extends PartitionReferenceEntry = PartitionReferenceEntry,
> {
  readonly familyKey: string;
  readonly parentPrompt?: string;
  readonly competencyElements: readonly string[];
  readonly referenceEntries: readonly TEntry[];
  readonly scoreableEntries: readonly TEntry[];
  readonly rubric: readonly RubricRuleDescriptor[];
  readonly coveredLabels: ReadonlySet<string>;
  readonly rubricCoverage: FamilyRubricCoverageState;
  readonly transcription: readonly TranscribedStep[];
  readonly ownedSteps: readonly OwnershipResolvedStep[];
  readonly hasLegibleSteps: boolean;
}

export interface BookletFamilyPartitionPlan<
  TEntry extends PartitionReferenceEntry = PartitionReferenceEntry,
> {
  readonly partitions: readonly ExerciseFamilyPartition<TEntry>[];
  readonly resolvedSteps: readonly OwnershipResolvedStep[];
  readonly unassignedSteps: readonly OwnershipResolvedStep[];
}

function collectCompetencyElements(
  entries: readonly PartitionReferenceEntry[],
): readonly string[] {
  const unique = new Set<string>();
  for (const entry of entries) {
    const clean = entry.elementoCompetencia?.trim();
    if (clean) {
      unique.add(clean);
    }
  }
  return [...unique];
}

function toComparatorStep(step: OwnershipResolvedStep): TranscribedStep {
  return {
    ...(step.ownershipKind === 'FAMILY_SHARED'
      ? { ownershipKind: step.ownershipKind }
      : {}),
    ...(step.continuityReviewFor
      ? { continuityReviewFor: step.continuityReviewFor }
      : {}),
    ejercicio: step.ejercicio,
    pagina: step.pagina,
    paso: step.paso,
    latex: step.latex,
    lectura: step.lectura,
    ...(step.marcaCierre !== undefined ? { marcaCierre: step.marcaCierre } : {}),
  };
}

function hasAttributableLegibleSteps(
  steps: readonly OwnershipResolvedStep[],
): boolean {
  return steps.some(
    (step) =>
      step.lectura === 'LEGIBLE' &&
      !step.continuityReviewFor &&
      step.ownershipKind === 'ITEM',
  );
}

export function planBookletFamilyPartitions<
  TEntry extends PartitionReferenceEntry,
>(input: {
  readonly referenceEntries: readonly TEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly rubric?: readonly RubricRuleDescriptor[];
  readonly targetExerciseId?: string;
}): BookletFamilyPartitionPlan<TEntry> {
  const { referenceEntries, transcription, rubric, targetExerciseId } = input;
  const resolvedSteps = resolveTranscriptionOwnership(
    transcription,
    referenceEntries,
  );
  if (referenceEntries.length === 0) {
    return {
      partitions: [],
      resolvedSteps,
      unassignedSteps: resolvedSteps,
    };
  }

  const parentKeys = resolveParentKeysForReference(referenceEntries);
  const entryById = new Map(
    referenceEntries.map((entry) => [entry.ejercicioId, entry]),
  );

  if (targetExerciseId !== undefined) {
    const targetEntry = entryById.get(targetExerciseId);
    if (!targetEntry) {
      throw new Error('No se encontró el ejercicio de la lectura editada.');
    }
    const familyKey = targetEntry.clavePadre ?? targetEntry.claveEjercicio;
    const parentEntry = targetEntry.clavePadre
      ? referenceEntries.find(
          (entry) => entry.claveEjercicio === targetEntry.clavePadre,
        )
      : undefined;
    const scopedEntries: TEntry[] = [
      ...(parentEntry && parentEntry.ejercicioId !== targetEntry.ejercicioId
        ? [parentEntry]
        : []),
      targetEntry,
    ];
    const scopedOwnedSteps = resolvedSteps.filter(
      (step) =>
        (step.ownershipKind === 'ITEM' &&
          step.resolvedExerciseId === targetExerciseId) ||
        (step.ownershipKind === 'FAMILY_SHARED' &&
          step.resolvedFamilyKey === familyKey) ||
        step.continuityReviewFor === targetEntry.claveEjercicio,
    );
    const resolvedRubric = resolveApplicableRubricForFamily(
      rubric,
      [targetEntry],
    );

    const partition: ExerciseFamilyPartition<TEntry> = {
      familyKey,
      ...(parentEntry?.enunciado ? { parentPrompt: parentEntry.enunciado } : {}),
      competencyElements: collectCompetencyElements(scopedEntries),
      referenceEntries: scopedEntries,
      scoreableEntries: [targetEntry],
      rubric: resolvedRubric.rules,
      coveredLabels: resolvedRubric.coveredLabels,
      rubricCoverage: resolvedRubric.state,
      transcription: scopedOwnedSteps.map(toComparatorStep),
      ownedSteps: scopedOwnedSteps,
      hasLegibleSteps: hasAttributableLegibleSteps(scopedOwnedSteps),
    };

    return {
      partitions: [partition],
      resolvedSteps: scopedOwnedSteps,
      unassignedSteps: resolvedSteps.filter(
        (step) =>
          step.ownershipKind === 'UNASSIGNED_REVIEW' &&
          !step.continuityReviewFor,
      ),
    };
  }

  const entriesByFamily = new Map<string, TEntry[]>();
  for (const entry of referenceEntries) {
    const familyKey = entry.clavePadre ?? entry.claveEjercicio;
    const bucket = entriesByFamily.get(familyKey) ?? [];
    bucket.push(entry);
    entriesByFamily.set(familyKey, bucket);
  }

  const stepsByFamily = new Map<string, OwnershipResolvedStep[]>();
  for (const familyKey of entriesByFamily.keys()) {
    stepsByFamily.set(familyKey, []);
  }

  const unassignedSteps: OwnershipResolvedStep[] = [];
  for (const step of resolvedSteps) {
    if (step.resolvedFamilyKey && stepsByFamily.has(step.resolvedFamilyKey)) {
      stepsByFamily.get(step.resolvedFamilyKey)!.push(step);
    } else {
      unassignedSteps.push(step);
    }
  }

  const partitions: ExerciseFamilyPartition<TEntry>[] = [];
  for (const [familyKey, familyEntries] of entriesByFamily.entries()) {
    const scoreableEntries = familyEntries.filter(
      (entry) => !parentKeys.has(entry.claveEjercicio),
    );
    if (scoreableEntries.length === 0) {
      continue;
    }
    const parentEntry = familyEntries.find(
      (entry) =>
        entry.claveEjercicio === familyKey &&
        parentKeys.has(entry.claveEjercicio),
    );
    const familyOwnedSteps = stepsByFamily.get(familyKey) ?? [];
    const resolvedRubric = resolveApplicableRubricForFamily(
      rubric,
      scoreableEntries,
    );

    partitions.push({
      familyKey,
      ...(parentEntry?.enunciado ? { parentPrompt: parentEntry.enunciado } : {}),
      competencyElements: collectCompetencyElements(familyEntries),
      referenceEntries: familyEntries,
      scoreableEntries,
      rubric: resolvedRubric.rules,
      coveredLabels: resolvedRubric.coveredLabels,
      rubricCoverage: resolvedRubric.state,
      transcription: familyOwnedSteps.map(toComparatorStep),
      ownedSteps: familyOwnedSteps,
      hasLegibleSteps: hasAttributableLegibleSteps(familyOwnedSteps),
    });
  }

  return {
    partitions,
    resolvedSteps,
    unassignedSteps,
  };
}

// Limit the model and its validation to covered items. Keep the full plan
// for the grade, so every uncovered item remains visible with a pending reason.
export function coveredPartition<TEntry extends PartitionReferenceEntry>(
  partition: ExerciseFamilyPartition<TEntry>,
): ExerciseFamilyPartition<TEntry> {
  const excluded = new Set(partition.scoreableEntries
    .filter(entry => !partition.coveredLabels.has(entry.ejercicio))
    .map(entry => entry.ejercicioId));
  if (!excluded.size) return partition;

  const allowed = (entry: TEntry) => !excluded.has(entry.ejercicioId);
  const referenceEntries = partition.referenceEntries.filter(allowed);
  const scoreableEntries = partition.scoreableEntries.filter(allowed);
  const ownedSteps = partition.ownedSteps.filter(step => step.continuityReviewFor
    ? scoreableEntries.some(entry => entry.claveEjercicio === step.continuityReviewFor)
    : !step.resolvedExerciseId || !excluded.has(step.resolvedExerciseId));
  return {
    ...partition,
    referenceEntries,
    scoreableEntries,
    competencyElements: collectCompetencyElements(referenceEntries),
    ownedSteps,
    transcription: ownedSteps.map(toComparatorStep),
    hasLegibleSteps: hasAttributableLegibleSteps(ownedSteps),
  };
}

export function partitionBookletByExerciseFamily<
  TEntry extends PartitionReferenceEntry,
>(input: {
  readonly referenceEntries: readonly TEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly rubric?: readonly RubricRuleDescriptor[];
  readonly targetExerciseId?: string;
}): readonly ExerciseFamilyPartition<TEntry>[] {
  return planBookletFamilyPartitions(input).partitions;
}

export interface StepLocationSource {
  readonly pagina: number;
  readonly paso: number;
}

export interface ResolvedReportCardTarget {
  readonly cardKey: string;
  readonly displayKeyOrLabel: string;
  readonly unassignedReview: boolean;
  readonly continuityBoundary?: string;
}

export interface ReportStepRoutingIndex {
  readonly referenceKeys: readonly string[];
  readonly orderedTranscription: readonly TranscribedStep[];
  locationKey(rawLabel: string, source: StepLocationSource): string;
  resolveTarget(
    rawLabel: string,
    source?: StepLocationSource,
  ): ResolvedReportCardTarget;
}

export function createReportStepRoutingIndex(input: {
  readonly referenceLabels: readonly string[];
  readonly assessmentItems: readonly Pick<
    ResultAssessmentItem,
    'ejercicioId' | 'ejercicio' | 'evidencia'
  >[];
  readonly transcription: readonly TranscribedStep[];
}): ReportStepRoutingIndex {
  const referenceDescriptors: OwnershipReferenceDescriptor[] = [];
  const seenKeys = new Set<string>();
  const keyById = new Map<string, string>();

  for (const item of input.assessmentItems) {
    const identity = exerciseIdentity(item.ejercicio);
    keyById.set(item.ejercicioId, identity.key);
    if (!seenKeys.has(identity.key)) {
      seenKeys.add(identity.key);
      referenceDescriptors.push({
        ejercicioId: item.ejercicioId,
        claveEjercicio: identity.key,
        clavePadre: identity.parentKey,
      });
    }
  }
  for (const label of input.referenceLabels) {
    const identity = exerciseIdentity(label);
    if (!seenKeys.has(identity.key)) {
      seenKeys.add(identity.key);
      referenceDescriptors.push({
        ejercicioId: `ref:${identity.key}`,
        claveEjercicio: identity.key,
        clavePadre: identity.parentKey,
      });
    }
    keyById.set(`ref:${identity.key}`, identity.key);
  }

  const referenceKeys = referenceDescriptors.map((item) => item.claveEjercicio);
  const anchorKey = ({ pagina, paso }: StepLocationSource) =>
    `${pagina}:${paso}`;
  const locationKey = (label: string, source: StepLocationSource) =>
    JSON.stringify([label, source.pagina, source.paso]);

  const hasConfirmedAssessmentOrLinks =
    input.assessmentItems.length > 0 ||
    input.transcription.some((step) => step.ejercicioId !== undefined);

  const resolvedSteps = resolveTranscriptionOwnership(
    input.transcription,
    hasConfirmedAssessmentOrLinks ? referenceDescriptors : [],
  );

  const resolvedKeyByLocation = new Map<string, string>();
  const continuityByLocation = new Map<string, string>();
  const unassignedLocations = new Set<string>();

  for (const step of resolvedSteps) {
    const loc = locationKey(step.ejercicio, step);
    if (step.continuityReviewFor) {
      continuityByLocation.set(loc, step.continuityReviewFor);
      unassignedLocations.add(loc);
      continue;
    }
    if (step.pasoId && step.ejercicioId === null && step.ownershipKind !== 'FAMILY_SHARED') {
      unassignedLocations.add(loc);
      continue;
    }
    if (step.ownershipKind === 'ITEM' && step.resolvedExerciseId) {
      const key = keyById.get(step.resolvedExerciseId);
      if (key) {
        resolvedKeyByLocation.set(loc, key);
      }
    } else if (
      step.ownershipKind === 'FAMILY_SHARED' &&
      step.resolvedFamilyKey
    ) {
      resolvedKeyByLocation.set(loc, step.resolvedFamilyKey);
    }
  }

  // Fallback only for standalone unpersisted report fixtures where an assessment item explicitly anchored an unlabelled step.
  const evidenceLinkedByAnchor = new Map<string, string | null>();
  for (const item of input.assessmentItems) {
    const evidence = item.evidencia;
    if (
      !evidence?.ejercicio ||
      !isUnidentifiedExerciseLabel(evidence.ejercicio)
    ) {
      continue;
    }
    const matches = resolvedSteps.filter(
      (step) =>
        anchorKey(step) === anchorKey(evidence) &&
        isUnidentifiedExerciseLabel(step.ejercicio),
    );
    if (matches.length !== 1) {
      continue;
    }
    const key = exerciseKeyInReference(item.ejercicio, referenceKeys);
    const pos = anchorKey(evidence);
    const previous = evidenceLinkedByAnchor.get(pos);
    evidenceLinkedByAnchor.set(
      pos,
      previous === undefined || previous === key ? key : null,
    );
  }

  return {
    referenceKeys,
    orderedTranscription: resolvedSteps,
    locationKey,
    resolveTarget(
      rawLabel: string,
      source?: StepLocationSource,
    ): ResolvedReportCardTarget {
      const loc = source ? locationKey(rawLabel, source) : undefined;
      const needsReview = Boolean(loc && unassignedLocations.has(loc));
      const boundary = loc ? continuityByLocation.get(loc) : undefined;
      const ownershipKey = loc ? resolvedKeyByLocation.get(loc) : undefined;
      const labelKey =
        ownershipKey ?? exerciseKeyInReference(rawLabel, referenceKeys);
      const cardKey =
        source && boundary
          ? JSON.stringify(['continuity', source.pagina, boundary])
          : needsReview && source
            ? JSON.stringify(['review', source.pagina, rawLabel])
            : (source && labelKey === 'sin identificar'
                ? evidenceLinkedByAnchor.get(anchorKey(source))
                : null) ?? labelKey;
      const displayKeyOrLabel = referenceKeys.includes(cardKey)
        ? cardKey
        : rawLabel;

      return {
        cardKey,
        displayKeyOrLabel,
        unassignedReview: needsReview,
        ...(boundary ? { continuityBoundary: boundary } : {}),
      };
    },
  };
}
