import { identifyPageInciso } from './page-inciso.js';
import {
  exerciseIdentity,
  exerciseKeyInReference,
} from '../../../common/validation/exercise-identity.js';
import type {
  StepOwnershipKind,
  TranscribedStep,
} from './booklet-evaluation.types.js';
import {
  detectAmbiguousPagePrefix,
  isUnidentifiedExerciseLabel,
  type AmbiguousPagePrefix,
} from './page-continuity-guard.js';

export interface OwnershipReferenceDescriptor {
  readonly ejercicioId: string;
  readonly claveEjercicio: string;
  readonly clavePadre?: string | null;
  readonly enunciado?: string;
}

export interface OwnershipResolvedStep extends TranscribedStep {
  readonly pageOrder: number;
  readonly physicalIndex: number;
  readonly resolvedExerciseId: string | null;
  readonly ownershipKind: StepOwnershipKind;
  readonly resolvedFamilyKey: string | null;
}

interface ActiveOwnershipContext {
  readonly kind: 'ITEM' | 'FAMILY_SHARED';
  readonly exerciseId: string | null;
  readonly familyKey: string;
}

function deriveParentKey(
  descriptor: OwnershipReferenceDescriptor,
): string | null {
  if (descriptor.clavePadre !== undefined) {
    return descriptor.clavePadre;
  }
  return exerciseIdentity(descriptor.claveEjercicio).parentKey;
}

function extractBareLocalLetter(label: string): string | null {
  const key = exerciseIdentity(label).key;
  return (
    /^([a-z])\.?$/u.exec(key)?.[1] ??
    /^\(?([a-z])\s*\)(?=$|[\s.:–—-])/u.exec(key)?.[1] ??
    null
  );
}

function embeddedInciso(latex: string | null): string | undefined {
  const match = /^(?:\\text\{\s*([a-z])\s*\)\s*\}|([a-z])\)(?=\s|\\|$))/iu.exec(
    latex?.trim() ?? '',
  );
  return (match?.[1] ?? match?.[2])?.toLowerCase();
}

export function resolveParentKeysForReference(
  reference: readonly OwnershipReferenceDescriptor[],
): Set<string> {
  const parents = new Set<string>();
  for (const item of reference) {
    const parentKey = deriveParentKey(item);
    if (parentKey !== null) {
      parents.add(parentKey);
    }
  }
  return parents;
}

function indexOwnershipReference(
  reference: readonly OwnershipReferenceDescriptor[],
) {
  const parentKeys = resolveParentKeysForReference(reference);
  const keyByExerciseId = new Map(
    reference.map((item) => [item.ejercicioId, item.claveEjercicio]),
  );
  const scoreableEntries = reference.filter(
    (item) => !parentKeys.has(item.claveEjercicio),
  );
  const scoreablesByFamily = new Map<string, OwnershipReferenceDescriptor[]>();
  const contextByKey = new Map<string, ActiveOwnershipContext>();
  for (const item of scoreableEntries) {
    const familyKey = deriveParentKey(item) ?? item.claveEjercicio;
    const list = scoreablesByFamily.get(familyKey) ?? [];
    list.push(item);
    scoreablesByFamily.set(familyKey, list);
    contextByKey.set(item.claveEjercicio, {
      kind: 'ITEM',
      exerciseId: item.ejercicioId,
      familyKey,
    });
  }
  // Raw headings and persisted foreign keys must use the same complete family.
  for (const familyKey of parentKeys) {
    const children = scoreablesByFamily.get(familyKey) ?? [];
    const parent = reference.find((item) => item.claveEjercicio === familyKey);
    contextByKey.set(
      familyKey,
      children.length === 1
        ? { kind: 'ITEM', exerciseId: children[0]!.ejercicioId, familyKey }
        : {
            kind: 'FAMILY_SHARED',
            exerciseId: parent?.ejercicioId ?? null,
            familyKey,
          },
    );
  }

  return {
    keyByExerciseId,
    scoreableEntries,
    contextByKey,
    familyReference: reference.map((item) => ({
      ...item,
      clavePadre: deriveParentKey(item),
    })),
  };
}

function physicalSteps(transcription: readonly TranscribedStep[]) {
  const pages = new Map<number, (TranscribedStep & { pageOrder: number })[]>();
  for (const step of transcription) {
    const page = pages.get(step.pagina) ?? [];
    const minimum = (page.at(-1)?.pageOrder ?? 0) + 1;
    const pageOrder =
      step.pageOrder !== undefined &&
      Number.isInteger(step.pageOrder) &&
      step.pageOrder >= minimum
        ? step.pageOrder
        : minimum;
    page.push({ ...step, pageOrder });
    pages.set(step.pagina, page);
  }
  return [...pages.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([pageNumber, steps]) => {
      const page = { pageNumber, steps };
      return steps.map((step, index) => ({ step, page, index }));
    });
}

export function resolveTranscriptionOwnership(
  transcription: readonly TranscribedStep[],
  reference: readonly OwnershipReferenceDescriptor[],
): OwnershipResolvedStep[] {
  const sorted = physicalSteps(transcription);

  if (reference.length === 0) {
    return sorted.map(({ step }, physicalIndex) => {
      const { continuityReviewFor, ...source } = step;
      const persisted = typeof step.ejercicioId === 'string';
      const explicitId =
        step.ejercicioId === undefined
          ? (step.resolvedExerciseId ?? null)
          : step.ejercicioId;
      const ownershipKind: StepOwnershipKind = persisted
        ? 'ITEM'
        : continuityReviewFor || explicitId === null
          ? 'UNASSIGNED_REVIEW'
          : (step.ownershipKind ?? 'ITEM');
      return {
        ...source,
        ...(!persisted && continuityReviewFor ? { continuityReviewFor } : {}),
        physicalIndex,
        resolvedExerciseId:
          ownershipKind === 'UNASSIGNED_REVIEW' ? null : explicitId,
        ownershipKind,
        resolvedFamilyKey: step.resolvedFamilyKey ?? null,
      };
    });
  }

  const { contextByKey, keyByExerciseId, scoreableEntries, familyReference } =
    indexOwnershipReference(reference);
  const allReferenceKeys = [...contextByKey.keys()];
  let activeContext: ActiveOwnershipContext | undefined;
  let embeddedHeading: ActiveOwnershipContext | undefined;
  let sawUnknownExplicitLabel = false;
  const closedKeys = new Set<string>();
  let ambiguousPrefix: AmbiguousPagePrefix | undefined;
  let inciso: ReturnType<typeof identifyPageInciso>;
  let closedPrefixFor: string | undefined;
  const resolved: OwnershipResolvedStep[] = [];

  for (const [physicalIndex, { step, page, index }] of sorted.entries()) {
    const previous = resolved.at(-1);
    const unidentified = isUnidentifiedExerciseLabel(step.ejercicio);
    const persisted = typeof step.ejercicioId === 'string';
    if (index === 0) {
      inciso =
        previous &&
        previous.pagina + 1 === step.pagina &&
        previous.resolvedExerciseId
          ? identifyPageInciso(
              page.steps,
              keyByExerciseId.get(previous.resolvedExerciseId),
              familyReference,
              closedKeys,
            )
          : undefined;
      ambiguousPrefix = detectAmbiguousPagePrefix({
        page,
        previousStep: previous,
        closedKeys,
        reference: familyReference,
        keyByExerciseId,
      });
    }
    // A stored link takes precedence over any inferred page boundary.
    if (!unidentified || persisted) {
      closedPrefixFor = undefined;
    } else if (
      previous &&
      previous.pagina !== step.pagina &&
      (previous.marcaCierre === 'RESPUESTA' ||
        previous.marcaCierre === 'LIMITE_VISIBLE') &&
      previous.resolvedExerciseId
    ) {
      closedPrefixFor = keyByExerciseId.get(previous.resolvedExerciseId);
    }

    if (
      previous?.pagina !== step.pagina ||
      previous?.marcaCierre ||
      step.ejercicioId !== undefined ||
      step.continuityReviewFor ||
      previous.ejercicio !== step.ejercicio
    ) {
      embeddedHeading = undefined;
    }
    const { continuityReviewFor, ...source } = step;
    const inferred =
      ambiguousPrefix && index < ambiguousPrefix.length
        ? ambiguousPrefix.openKey
        : closedPrefixFor;
    const confirmedInciso =
      inciso && index < inciso.length ? inciso.key : undefined;
    const reviewFor =
      persisted || confirmedInciso
        ? undefined
        : (continuityReviewFor ?? inferred);
    if (persisted) {
      const linkedKey = keyByExerciseId.get(step.ejercicioId);
      activeContext = linkedKey ? contextByKey.get(linkedKey) : undefined;
    } else if (confirmedInciso) {
      activeContext = contextByKey.get(confirmedInciso);
    } else if (
      !reviewFor &&
      step.ejercicioId === null &&
      step.ownershipKind === 'FAMILY_SHARED' &&
      step.resolvedFamilyKey
    ) {
      const shared = contextByKey.get(step.resolvedFamilyKey);
      // A stored heading is context only, even if the visible reference is later narrowed.
      activeContext = shared?.kind === 'FAMILY_SHARED' ? shared : undefined;
    } else if (reviewFor || step.ejercicioId === null) {
      activeContext = undefined;
    } else if (unidentified) {
      if (
        !activeContext &&
        scoreableEntries.length === 1 &&
        !sawUnknownExplicitLabel
      ) {
        activeContext = contextByKey.get(scoreableEntries[0]!.claveEjercicio);
      }
    } else {
      const identity = exerciseIdentity(step.ejercicio);
      const previousContext: ActiveOwnershipContext | undefined = activeContext;
      activeContext = identity.ambiguous
        ? undefined
        : contextByKey.get(
            exerciseKeyInReference(step.ejercicio, allReferenceKeys),
          );
      if (!activeContext && !identity.ambiguous && previousContext) {
        const letter = extractBareLocalLetter(step.ejercicio);
        if (letter)
          activeContext = contextByKey.get(previousContext.familyKey + letter);
      }
      // The reader may repeat the parent number while preserving the printed
      // subheading in the text. Never infer an inciso from a mathematical variable.
      if (activeContext?.kind === 'FAMILY_SHARED') {
        const letter = embeddedInciso(step.latex);
        if (letter) {
          embeddedHeading = contextByKey.get(activeContext.familyKey + letter);
        }
        if (
          embeddedHeading?.kind === 'ITEM' &&
          embeddedHeading.familyKey === activeContext.familyKey
        ) {
          activeContext = embeddedHeading;
        }
      }
      if (!activeContext) sawUnknownExplicitLabel = true;
    }

    if (activeContext?.kind === 'ITEM' && activeContext.exerciseId) {
      const key = keyByExerciseId.get(activeContext.exerciseId)!;
      if (
        step.marcaCierre === 'RESPUESTA' ||
        step.marcaCierre === 'LIMITE_VISIBLE'
      ) {
        closedKeys.add(key);
      } else {
        closedKeys.delete(key);
      }
    }

    resolved.push({
      ...source,
      ...(reviewFor ? { continuityReviewFor: reviewFor } : {}),
      physicalIndex,
      resolvedExerciseId: activeContext?.exerciseId ?? null,
      ownershipKind: activeContext?.kind ?? 'UNASSIGNED_REVIEW',
      resolvedFamilyKey: reviewFor
        ? (contextByKey.get(reviewFor)?.familyKey ?? reviewFor)
        : (activeContext?.familyKey ?? null),
    });
  }

  return resolved;
}
