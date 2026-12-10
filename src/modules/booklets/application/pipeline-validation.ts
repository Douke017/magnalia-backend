import { OBSERVATION_CATEGORIES } from '../../../common/constants/app.constants.js';
import {
  InvalidBookletResultError,
  type ComparisonResult,
  type PageTranscription,
} from './ports/booklet-pipeline.port.js';
import type {
  BookletIssue,
  Phase1Observation,
  TranscribedStep,
} from './types/booklets.types.js';

export const UNCERTAIN_READING_MESSAGE =
  'Algunos pasos requieren revisión por lectura dudosa.';

function isText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= max
  );
}

function isUncertainStep(step: TranscribedStep): boolean {
  return step.lectura === 'DUDOSA' || step.latex === null;
}

export function validatePage(result: {
  model: string;
  steps: unknown;
}): PageTranscription {
  if (!isText(result.model, 180) || !Array.isArray(result.steps)) {
    throw new InvalidBookletResultError();
  }
  const steps = (result.steps as unknown[]).map((input) => {
    if (input === null || typeof input !== 'object')
      throw new InvalidBookletResultError();
    const { ejercicio: exercise, latex, lectura: reading } = input as Record<string, unknown>;
    if (
      !isText(exercise, 80) ||
      (reading !== 'LEGIBLE' && reading !== 'DUDOSA') ||
      (latex !== null && !isText(latex, 9000)) ||
      (reading === 'LEGIBLE' && latex === null)
    ) {
      throw new InvalidBookletResultError();
    }
    return {
      ejercicio: exercise.trim(),
      latex: reading === 'DUDOSA' ? null : latex!.trim(),
      lectura: reading,
    } as const;
  });
  return { model: result.model.trim(), steps };
}

export function uncertainReadingIssue(
  transcription: readonly TranscribedStep[],
  observations: readonly Phase1Observation[],
): BookletIssue[] {
  return transcription.some(isUncertainStep) ||
    observations.some((o) => o.categoria === 'DUDA_DE_LECTURA')
    ? [
        {
          codigo: 'LECTURA_DUDOSA',
          mensaje: UNCERTAIN_READING_MESSAGE,
          reintentable: false,
        },
      ]
    : [];
}

function anchor(
  step: Pick<TranscribedStep, 'ejercicio' | 'pagina' | 'paso'>,
): string {
  return JSON.stringify([step.ejercicio, step.pagina, step.paso]);
}

export function uncertainReadingObservations(
  transcription: readonly TranscribedStep[],
): Phase1Observation[] {
  return transcription
    .filter(isUncertainStep)
    .map(({ ejercicio: exercise, pagina: page, paso: step }) => ({
      ejercicio: exercise,
      pagina: page,
      paso: step,
      categoria: 'DUDA_DE_LECTURA',
      detalle:
        'No se distingue con certeza el desarrollo de este paso en la página indicada.',
    }));
}

export function validateComparison(
  result: ComparisonResult,
  transcription: readonly TranscribedStep[],
  maximum: number | null,
): ComparisonResult {
  if (
    !isText(result.model, 180) ||
    !Array.isArray(result.observations)
  ) {
    throw new InvalidBookletResultError();
  }
  const sources = new Map(transcription.map((step) => [anchor(step), step]));
  const observations = uncertainReadingObservations(transcription);
  for (const observation of result.observations) {
    if (!observation) throw new InvalidBookletResultError();
    const step = sources.get(anchor(observation));
    if (
      !step ||
      !isText(observation.detalle, 4000) ||
      !OBSERVATION_CATEGORIES.includes(observation.categoria)
    ) {
      throw new InvalidBookletResultError();
    }
    if (!isUncertainStep(step)) {
      observations.push({
        ejercicio: step.ejercicio,
        pagina: step.pagina,
        paso: step.paso,
        categoria: observation.categoria,
        detalle: observation.detalle.trim(),
      });
    }
  }

  const hasDoubt = observations.some((o) => o.categoria === 'DUDA_DE_LECTURA');
  const score = maximum === null || hasDoubt ? null : result.estimatedScore;
  if (
    score !== null &&
    (!Number.isFinite(score) || score < 0 || score > maximum!)
  ) {
    throw new InvalidBookletResultError();
  }
  return {
    model: result.model.trim(),
    observations,
    estimatedScore: score,
  };
}
