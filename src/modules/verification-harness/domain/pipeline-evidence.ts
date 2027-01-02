import { OBSERVATION_CATEGORIES } from '../../../common/constants/app.constants.js';
import type {
  BookletIssue,
  Phase1Observation,
  TranscribedStep,
} from './booklet-evaluation.types.js';
import {
  isBoundedText,
  isUncertainStep,
  normalizeReadingStep,
  normalizeStepRegion,
} from './step-normalizer.js';

export { isBoundedText, normalizeReadingStep, normalizeStepRegion };

export const UNCERTAIN_READING_MESSAGE =
  'Algunos pasos requieren revisión por lectura dudosa.';

export function uncertainReadingIssue(
  transcription: readonly TranscribedStep[],
  observations: readonly Phase1Observation[],
): BookletIssue[] {
  return transcription.some(isUncertainStep) ||
    observations.some((obs) => obs.categoria === 'DUDA_DE_LECTURA')
    ? [
        {
          codigo: 'LECTURA_DUDOSA',
          mensaje: UNCERTAIN_READING_MESSAGE,
          reintentable: false,
        },
      ]
    : [];
}

function stepAnchorKey(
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

export function anchorComparisonObservations(
  transcription: readonly TranscribedStep[],
  proposed: readonly Phase1Observation[],
): Phase1Observation[] {
  const exactSources = new Map(
    transcription.map((step) => [stepAnchorKey(step), step]),
  );
  const byPageAndStep = new Map<string, TranscribedStep[]>();
  for (const step of transcription) {
    const key = `${step.pagina}:${step.paso}`;
    const list = byPageAndStep.get(key) ?? [];
    list.push(step);
    byPageAndStep.set(key, list);
  }

  const observations = uncertainReadingObservations(transcription);
  const warnedContinuityPages = new Set<number>();
  for (const step of transcription) {
    if (
      !step.continuityReviewFor ||
      isUncertainStep(step) ||
      warnedContinuityPages.has(step.pagina)
    ) {
      continue;
    }
    warnedContinuityPages.add(step.pagina);
    observations.push({
      ejercicio: step.ejercicio,
      pagina: step.pagina,
      paso: step.paso,
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
      detalle:
        'Revisa el inicio de esta hoja. La numeración se repite y no permite identificar el ejercicio con certeza.',
    });
  }

  for (const observation of proposed) {
    if (!observation) {
      continue;
    }
    const matchedStep =
      exactSources.get(stepAnchorKey(observation)) ??
      (() => {
        const candidates = byPageAndStep.get(
          `${observation.pagina}:${observation.paso}`,
        );
        return candidates?.length === 1 ? candidates[0] : undefined;
      })();

    if (
      !matchedStep ||
      !isBoundedText(observation.detalle, 4000) ||
      !OBSERVATION_CATEGORIES.includes(observation.categoria)
    ) {
      continue;
    }

    if (!isUncertainStep(matchedStep) && !matchedStep.continuityReviewFor) {
      observations.push({
        ejercicio: matchedStep.ejercicio,
        pagina: matchedStep.pagina,
        paso: matchedStep.paso,
        categoria: observation.categoria,
        detalle: observation.detalle.trim(),
      });
    }
  }

  return observations;
}
