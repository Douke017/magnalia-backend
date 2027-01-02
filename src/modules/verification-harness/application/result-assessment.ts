import { resolveTranscriptionOwnership } from '../domain/step-ownership.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';
import { parentExerciseKeys } from '../../exams/domain/reference-exercises.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import { assessBookletResults as assess } from '../domain/result-assessment.js';
import type { ModelItemVerdict } from './ports/verification.port.js';

type AssessmentInput = Omit<Parameters<typeof assess>[0], 'reference' | 'verdicts'> & {
  readonly reference: readonly ReferenceEntry[];
  readonly verdicts: readonly ModelItemVerdict[];
};

export function assessBookletResults(
  input: Omit<AssessmentInput, 'resolvedSteps'> & (
    | Pick<AssessmentInput, 'resolvedSteps'>
    | { readonly transcription: readonly TranscribedStep[] }
  ),
): ReturnType<typeof assess> {
  const parents = parentExerciseKeys(input.reference);
  return assess({
    ...input,
    resolvedSteps: 'resolvedSteps' in input
      ? input.resolvedSteps
      : resolveTranscriptionOwnership(input.transcription, input.reference),
    reference: input.reference.map(({ ejercicioId, ejercicio, claveEjercicio, clavePadre, criterioResultado }) => ({
      ejercicioId, ejercicio, claveEjercicio, clavePadre, criterioResultado,
      evaluable: !parents.has(claveEjercicio),
    })),
    verdicts: input.verdicts.map(({ ejercicioId, estado, motivo, resultadoLeido, evidencia }) => ({
      ejercicioId, estado, motivo, resultadoLeido, evidencia,
    })),
  });
}
