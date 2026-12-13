import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import { validateComparison } from './pipeline-validation.js';
import type { BookletComparator, ComparisonInput, ComparisonResult } from './ports/booklet-pipeline.port.js';
import type { TranscribedStep } from './types/booklets.types.js';

export function numberExerciseSteps(transcription: readonly TranscribedStep[]): TranscribedStep[] {
  const lastStepByExercise = new Map<string, number>();
  return transcription.map((step) => {
    const { key } = exerciseIdentity(step.ejercicio);
    const paso = (lastStepByExercise.get(key) ?? 0) + 1;
    lastStepByExercise.set(key, paso);
    return { ...step, paso };
  });
}

export async function compareBookletSteps(
  comparator: BookletComparator,
  { reference, transcription }: ComparisonInput,
): Promise<ComparisonResult> {
  // Keep the normalized keys and unique row numbers internal. Published
  // observations point to the original label, page and stored step.
  const referenceByKey = reference.flatMap((exercise) => {
    const identity = exerciseIdentity(exercise.ejercicio);
    return identity.ambiguous ? [] : [{ ...exercise, ejercicio: `item:${identity.key}` }];
  });
  const identities = transcription.map((step) => exerciseIdentity(step.ejercicio));
  const rows = transcription.map((step, index) => {
    const { key, ambiguous } = identities[index]!;
    return { ...step, ejercicio: ambiguous ? 'ambiguous' : `item:${key}`, paso: index + 1 };
  });
  const result = validateComparison(
    await comparator.compare({ reference: referenceByKey, transcription: rows }),
    rows,
  );
  return {
    model: result.model,
    observations: result.observations.map((observation) => {
      const index = observation.paso - 1;
      const { ejercicio, pagina, paso } = transcription[index]!;
      return {
        ...observation, ejercicio, pagina, paso,
        detalle: identities[index]!.ambiguous && observation.categoria === 'PROCEDIMIENTO_POR_REVISAR'
          ? 'La etiqueta del inciso es ambigua. Revise la asociación con la referencia.'
          : observation.detalle,
      };
    }),
  };
}
