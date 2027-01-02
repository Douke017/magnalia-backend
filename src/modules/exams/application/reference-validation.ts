import {
  isReferenceExerciseLabel,
  isReferenceStepContent,
  isReferenceStepNumber,
  stripGroupingCriteria,
} from '../domain/reference-exercises.js';
import { InvalidReferenceResultError } from './ports/reference-solver.port.js';
import { parseProposedResultCriterion } from './result-criterion-parser.js';
import type {
  ReferenceExercise,
  ReferenceStep,
} from './types/exams.types.js';

const MAX_ISSUE_MESSAGE_LENGTH = 240;

export function sanitizeIssueMessage(
  raw: string | undefined,
  fallback: string,
): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const source = trimmed.length > 0 ? trimmed : fallback;
  const chars = Array.from(source);
  if (chars.length <= MAX_ISSUE_MESSAGE_LENGTH) {
    return source;
  }
  return chars.slice(0, MAX_ISSUE_MESSAGE_LENGTH).join('');
}

export function validateReferenceExercises(
  raw: unknown,
): ReferenceExercise[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new InvalidReferenceResultError(
      'La referencia debe contener al menos un ejercicio resuelto.',
    );
  }

  const normalized: ReferenceExercise[] = [];

  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new InvalidReferenceResultError(
        'Cada ejercicio de la referencia debe ser un objeto valido.',
      );
    }

    const record = item as Record<string, unknown>;
    if (typeof record['ejercicio'] !== 'string') {
      throw new InvalidReferenceResultError(
        'Cada ejercicio debe incluir un identificador textual.',
      );
    }
    const exercise = record['ejercicio'].trim();
    if (!isReferenceExerciseLabel(exercise)) {
      throw new InvalidReferenceResultError(
        'El identificador del ejercicio excede los limites permitidos.',
      );
    }

    const rawSteps = record['pasos'];
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
      throw new InvalidReferenceResultError(
        'Cada ejercicio debe incluir al menos un paso en LaTeX.',
      );
    }

    const seenNumbers = new Set<number>();
    const steps: ReferenceStep[] = [];

    for (const rawStep of rawSteps) {
      if (
        typeof rawStep !== 'object' ||
        rawStep === null ||
        Array.isArray(rawStep)
      ) {
        throw new InvalidReferenceResultError(
          'Cada paso de la referencia debe ser un objeto valido.',
        );
      }

      const stepRecord = rawStep as Record<string, unknown>;
      const number = stepRecord['numero'];
      if (
        typeof number !== 'number' ||
        !isReferenceStepNumber(number, seenNumbers)
      ) {
        throw new InvalidReferenceResultError(
          'Cada paso debe tener un numero entero positivo unico.',
        );
      }
      seenNumbers.add(number);

      if (typeof stepRecord['latex'] !== 'string') {
        throw new InvalidReferenceResultError(
          'Cada paso debe incluir contenido LaTeX textual.',
        );
      }
      const latex = stepRecord['latex'].trim();
      if (!isReferenceStepContent(latex)) {
        throw new InvalidReferenceResultError(
          'El contenido LaTeX de un paso esta vacio o supera el maximo permitido.',
        );
      }

      steps.push({ numero: number, latex });
    }

    steps.sort((a, b) => a.numero - b.numero);
    const proposedCriterion = parseProposedResultCriterion(
      record['criterioResultado'],
    );
    const prompt = typeof record['enunciado'] === 'string' ? record['enunciado'].trim() : '';
    normalized.push({
      ejercicio: exercise,
      ...(isReferenceStepContent(prompt) && !prompt.includes('\0') ? { enunciado: prompt } : {}),
      pasos: steps,
      ...(proposedCriterion ? { criterioResultado: proposedCriterion } : {}),
    });
  }

  return stripGroupingCriteria(normalized);
}
