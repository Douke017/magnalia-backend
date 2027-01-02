import { exerciseIdentity, exerciseKeyInReference } from '../../../common/validation/exercise-identity.js';
import type { TranscribedStep } from './booklet-evaluation.types.js';

type Anchor = Pick<TranscribedStep, 'pagina' | 'paso'> & { readonly ejercicio?: string };

export function evidenceExerciseKey(
  label: string | undefined,
  referenceKeys: readonly string[],
): string | undefined {
  if (!label?.trim()) return;
  const identity = exerciseIdentity(label);
  if (!identity.ambiguous) return exerciseKeyInReference(label, referenceKeys);
}

export function indexTranscriptionEvidence<TStep extends TranscribedStep>(
  transcription: readonly TStep[],
  referenceKeys: readonly string[],
) {
  const anchorKey = (anchor: Anchor): string | undefined => {
    const exercise = evidenceExerciseKey(anchor.ejercicio, referenceKeys);
    if (exercise) return JSON.stringify([exercise, anchor.pagina, anchor.paso]);
  };
  const steps = new Map<string, TStep | null>();
  for (const step of transcription) {
    const key = anchorKey(step);
    if (key !== undefined) steps.set(key, steps.has(key) ? null : step);
  }
  return (anchor: Anchor): TStep | undefined => {
    const key = anchorKey(anchor);
    return key === undefined ? undefined : steps.get(key) ?? undefined;
  };
}
