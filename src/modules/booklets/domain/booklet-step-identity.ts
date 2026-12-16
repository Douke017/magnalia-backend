import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type { TranscribedStep } from './booklet-evaluation.types.js';

export function numberExerciseSteps(
  transcription: readonly TranscribedStep[],
): TranscribedStep[] {
  const lastStepByExercise = new Map<string, number>();
  return transcription.map((step) => {
    const { key } = exerciseIdentity(step.ejercicio);
    const paso = (lastStepByExercise.get(key) ?? 0) + 1;
    lastStepByExercise.set(key, paso);
    return { ...step, paso };
  });
}
