import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';

// One counter per booklet. Two labels can share a step number on the same page.
export function createStepCounter() {
  const lastStepByExercise = new Map<string, number>();
  return (label: string): number => {
    const { key } = exerciseIdentity(label);
    const next = (lastStepByExercise.get(key) ?? 0) + 1;
    lastStepByExercise.set(key, next);
    return next;
  };
}
