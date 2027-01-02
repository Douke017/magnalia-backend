import { stepAnchorKey } from './booklet-step-identity.js';
import type {
  Phase1Observation,
  ResultAssessment,
} from './booklet-evaluation.types.js';
import type {
  OwnershipReferenceDescriptor,
  OwnershipResolvedStep,
} from './step-ownership.js';

// Apply this only after scoring. The original observations must still veto a
// conflicting verdict, even when the resulting feedback needs a review category.
export function reviewFeedback(
  observations: readonly Phase1Observation[],
  steps: readonly OwnershipResolvedStep[],
  assessment: ResultAssessment,
  reference: readonly OwnershipReferenceDescriptor[],
): Phase1Observation[] {
  const decided = new Set(
    assessment.items
      .filter((item) => item.estado !== 'PENDIENTE')
      .map((item) => item.ejercicioId),
  );
  // A selective run cannot certify shared work on behalf of omitted siblings.
  const families = new Set<string>();
  const incomplete = new Set<string>();
  for (const entry of reference) {
    if (!entry.clavePadre) continue;
    families.add(entry.clavePadre);
    if (!decided.has(entry.ejercicioId)) incomplete.add(entry.clavePadre);
  }
  const verified = new Set(
    steps
      .filter((step) => {
        if (step.lectura !== 'LEGIBLE') return false;
        if (step.ownershipKind === 'ITEM') {
          return (
            step.resolvedExerciseId !== null &&
            decided.has(step.resolvedExerciseId)
          );
        }
        const family = step.resolvedFamilyKey;
        return (
          step.ownershipKind === 'FAMILY_SHARED' &&
          family !== null &&
          families.has(family) &&
          !incomplete.has(family)
        );
      })
      .map(stepAnchorKey),
  );
  return observations.map((observation) => {
    if (
      observation.categoria !== 'ERROR_SUSTENTADO' ||
      verified.has(stepAnchorKey(observation))
    ) {
      return observation;
    }
    return {
      ...observation,
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
    };
  });
}
