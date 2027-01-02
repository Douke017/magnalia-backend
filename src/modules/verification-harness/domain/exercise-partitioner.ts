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

export interface ExerciseFamilyPartition<
  TEntry extends PartitionReferenceEntry = PartitionReferenceEntry,
> {
  readonly familyKey: string;
  readonly parentPrompt?: string;
  readonly competencyElements: readonly string[];
  readonly referenceEntries: readonly TEntry[];
  readonly scoreableEntries: readonly TEntry[];
  readonly rubric: readonly RubricRuleDescriptor[];
  readonly transcription: readonly TranscribedStep[];
  readonly hasLegibleSteps: boolean;
}

function resolveParentExerciseKeys(
  entries: readonly PartitionReferenceEntry[],
): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      entry.clavePadre === null ? [] : [entry.clavePadre],
    ),
  );
}

function filterApplicableRubric(
  rubric: readonly RubricRuleDescriptor[] | undefined,
  familyEntries: readonly PartitionReferenceEntry[],
): readonly RubricRuleDescriptor[] {
  if (!rubric || rubric.length === 0) {
    return [];
  }
  const familyLabels = new Set(familyEntries.map((entry) => entry.ejercicio));
  return rubric.filter(
    (rule) =>
      !rule.ejercicios ||
      rule.ejercicios.length === 0 ||
      rule.ejercicios.some((label) => familyLabels.has(label)),
  );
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

function stripPersistenceFields(step: TranscribedStep): TranscribedStep {
  const {
    ejercicio,
    pagina,
    paso,
    latex,
    lectura,
    marcaCierre,
    continuityReviewFor,
  } = step;
  return {
    ...(continuityReviewFor ? { continuityReviewFor } : {}),
    ejercicio,
    pagina,
    paso,
    latex,
    lectura,
    ...(marcaCierre !== undefined ? { marcaCierre } : {}),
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
  const { referenceEntries, transcription, rubric, targetExerciseId } = input;
  if (referenceEntries.length === 0) {
    return [];
  }

  const parentKeys = resolveParentExerciseKeys(referenceEntries);
  const referenceKeys = referenceEntries.map((entry) => entry.claveEjercicio);
  const entryById = new Map(
    referenceEntries.map((entry) => [entry.ejercicioId, entry]),
  );

  if (targetExerciseId !== undefined) {
    const targetEntry = entryById.get(targetExerciseId);
    if (!targetEntry) {
      throw new Error('No se encontró el ejercicio de la lectura editada.');
    }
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
    let currentResolvedId: string | null = null;
    const scopedSteps: TranscribedStep[] = [];
    for (const step of transcription) {
      if (step.continuityReviewFor) {
        currentResolvedId = null;
        if (step.continuityReviewFor === targetEntry.claveEjercicio) {
          scopedSteps.push(stripPersistenceFields(step));
        }
        continue;
      }
      let resolvedId: string | null = null;
      if (step.ejercicioId !== undefined) {
        resolvedId = step.ejercicioId;
      } else if (isUnidentifiedExerciseLabel(step.ejercicio)) {
        resolvedId = currentResolvedId;
      } else {
        const matchedKey = exerciseKeyInReference(step.ejercicio, referenceKeys);
        resolvedId =
          referenceEntries.find((entry) => entry.claveEjercicio === matchedKey)
            ?.ejercicioId ?? null;
      }
      currentResolvedId = resolvedId;
      if (resolvedId === targetExerciseId) {
        scopedSteps.push(stripPersistenceFields(step));
      }
    }

    return [
      {
        familyKey: targetEntry.clavePadre ?? targetEntry.claveEjercicio,
        ...(parentEntry?.enunciado ? { parentPrompt: parentEntry.enunciado } : {}),
        competencyElements: collectCompetencyElements(scopedEntries),
        referenceEntries: scopedEntries,
        scoreableEntries: [targetEntry],
        rubric: filterApplicableRubric(rubric, scopedEntries),
        transcription: scopedSteps,
        hasLegibleSteps: scopedSteps.some((step) => step.lectura === 'LEGIBLE'),
      },
    ];
  }

  const entriesByFamily = new Map<string, TEntry[]>();
  const familyByReferenceKey = new Map<string, string>();
  for (const entry of referenceEntries) {
    const familyKey = entry.clavePadre ?? entry.claveEjercicio;
    const bucket = entriesByFamily.get(familyKey) ?? [];
    bucket.push(entry);
    entriesByFamily.set(familyKey, bucket);
    familyByReferenceKey.set(entry.claveEjercicio, familyKey);
    familyByReferenceKey.set(familyKey, familyKey);
  }

  const stepsByFamily = new Map<string, TranscribedStep[]>();
  for (const familyKey of entriesByFamily.keys()) {
    stepsByFamily.set(familyKey, []);
  }

  let activeFamilyKey: string | null = null;
  let leadingUnidentified: TranscribedStep[] = [];

  for (const step of transcription) {
    if (step.continuityReviewFor) {
      activeFamilyKey = null;
      const targetFamily = familyByReferenceKey.get(step.continuityReviewFor);
      if (targetFamily) {
        stepsByFamily.get(targetFamily)?.push(step);
      }
      continue;
    }

    if (step.ejercicioId) {
      const persistedEntry = entryById.get(step.ejercicioId);
      const persistedFamily = persistedEntry
        ? (persistedEntry.clavePadre ?? persistedEntry.claveEjercicio)
        : null;
      activeFamilyKey = persistedFamily;
      if (persistedFamily) {
        if (leadingUnidentified.length > 0) {
          stepsByFamily.get(persistedFamily)?.push(...leadingUnidentified);
          leadingUnidentified = [];
        }
        stepsByFamily.get(persistedFamily)?.push(step);
      }
      continue;
    }

    if (isUnidentifiedExerciseLabel(step.ejercicio)) {
      if (activeFamilyKey !== null) {
        stepsByFamily.get(activeFamilyKey)?.push(step);
      } else {
        leadingUnidentified.push(step);
      }
      continue;
    }

    const identity = exerciseIdentity(step.ejercicio);
    const matchedReferenceKey = !identity.ambiguous
      ? exerciseKeyInReference(step.ejercicio, referenceKeys)
      : undefined;
    const resolvedFamily =
      (matchedReferenceKey && familyByReferenceKey.get(matchedReferenceKey)) ??
      (identity.parentKey && familyByReferenceKey.get(identity.parentKey)) ??
      familyByReferenceKey.get(identity.key) ??
      null;

    activeFamilyKey = resolvedFamily;
    if (resolvedFamily !== null) {
      if (leadingUnidentified.length > 0) {
        stepsByFamily.get(resolvedFamily)?.push(...leadingUnidentified);
        leadingUnidentified = [];
      }
      stepsByFamily.get(resolvedFamily)?.push(step);
    }
  }

  if (leadingUnidentified.length > 0) {
    for (const bucket of stepsByFamily.values()) {
      bucket.push(...leadingUnidentified);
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
    const familySteps = stepsByFamily.get(familyKey) ?? [];
    partitions.push({
      familyKey,
      ...(parentEntry?.enunciado ? { parentPrompt: parentEntry.enunciado } : {}),
      competencyElements: collectCompetencyElements(familyEntries),
      referenceEntries: familyEntries,
      scoreableEntries,
      rubric: filterApplicableRubric(rubric, familyEntries),
      transcription: familySteps,
      hasLegibleSteps: familySteps.some((step) => step.lectura === 'LEGIBLE'),
    });
  }

  return partitions;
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
  const referenceKeys = [
    ...new Set(
      [
        ...input.referenceLabels,
        ...input.assessmentItems.map((item) => item.ejercicio),
      ].map((label) => exerciseIdentity(label).key),
    ),
  ];

  const anchorKey = ({ pagina, paso }: StepLocationSource) =>
    `${pagina}:${paso}`;
  const locationKey = (label: string, source: StepLocationSource) =>
    JSON.stringify([label, source.pagina, source.paso]);

  const itemKeysById = new Map(
    input.assessmentItems.map((item) => [
      item.ejercicioId,
      exerciseIdentity(item.ejercicio).key,
    ]),
  );
  const linkedByLocation = new Map<string, string>();
  const continuityByLocation = new Map<string, string>();

  for (const step of input.transcription) {
    const resolvedKey =
      step.ejercicioId !== null && step.ejercicioId !== undefined
        ? itemKeysById.get(step.ejercicioId)
        : undefined;
    const loc = locationKey(step.ejercicio, step);
    if (resolvedKey) {
      linkedByLocation.set(loc, resolvedKey);
    }
    if (step.continuityReviewFor) {
      continuityByLocation.set(loc, step.continuityReviewFor);
    }
  }

  const unassignedLocations = new Set(
    input.transcription
      .filter(
        (step) =>
          Boolean(step.continuityReviewFor) ||
          (Boolean(step.pasoId) && step.ejercicioId === null),
      )
      .map((step) => locationKey(step.ejercicio, step)),
  );

  const continuationAnchors = new Map<string, string | null>();
  for (const item of input.assessmentItems) {
    const evidence = item.evidencia;
    if (
      !evidence?.ejercicio ||
      !isUnidentifiedExerciseLabel(evidence.ejercicio)
    ) {
      continue;
    }
    const matches = input.transcription.filter(
      (step) =>
        anchorKey(step) === anchorKey(evidence) &&
        isUnidentifiedExerciseLabel(step.ejercicio),
    );
    if (matches.length !== 1) {
      continue;
    }
    const key = exerciseKeyInReference(item.ejercicio, referenceKeys);
    const pos = anchorKey(evidence);
    const previous = continuationAnchors.get(pos);
    continuationAnchors.set(
      pos,
      previous === undefined || previous === key ? key : null,
    );
  }

  const orderedTranscription = [...input.transcription].sort(
    (left, right) => left.pagina - right.pagina,
  );
  const continuationsByAnchor = new Map<string, string>();
  let unlabelledRun: TranscribedStep[] = [];
  const flushUnlabelledRun = () => {
    const linkedKeys = new Set(
      unlabelledRun.flatMap((step) => {
        const key = continuationAnchors.get(anchorKey(step));
        return key === undefined ? [] : [key];
      }),
    );
    const soleKey = linkedKeys.values().next().value;
    if (linkedKeys.size === 1 && soleKey) {
      for (const step of unlabelledRun) {
        continuationsByAnchor.set(anchorKey(step), soleKey);
      }
    }
    unlabelledRun = [];
  };

  for (const step of orderedTranscription) {
    const previous = unlabelledRun.at(-1);
    if (
      previous &&
      (step.pagina !== previous.pagina ||
        step.paso !== previous.paso + 1 ||
        previous.marcaCierre === 'LIMITE_VISIBLE')
    ) {
      flushUnlabelledRun();
    }
    if (
      isUnidentifiedExerciseLabel(step.ejercicio) &&
      !unassignedLocations.has(locationKey(step.ejercicio, step))
    ) {
      unlabelledRun.push(step);
    } else {
      flushUnlabelledRun();
    }
  }
  flushUnlabelledRun();

  return {
    referenceKeys,
    orderedTranscription,
    locationKey,
    resolveTarget(
      rawLabel: string,
      source?: StepLocationSource,
    ): ResolvedReportCardTarget {
      const loc = source ? locationKey(rawLabel, source) : undefined;
      const labelKey =
        (loc ? linkedByLocation.get(loc) : undefined) ??
        exerciseKeyInReference(rawLabel, referenceKeys);
      const needsReview = Boolean(loc && unassignedLocations.has(loc));
      const boundary = loc ? continuityByLocation.get(loc) : undefined;
      const cardKey =
        source && boundary
          ? JSON.stringify(['continuity', source.pagina, boundary])
          : needsReview && source
            ? JSON.stringify(['review', source.pagina, rawLabel])
            : (source && labelKey === 'sin identificar'
                ? continuationsByAnchor.get(anchorKey(source))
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
