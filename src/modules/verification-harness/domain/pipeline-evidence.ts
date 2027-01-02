import { stepAnchorKey } from './booklet-step-identity.js';
import { OBSERVATION_CATEGORIES } from '../../../common/constants/app.constants.js';
import {
  exerciseIdentity,
  exerciseKeyInReference,
} from '../../../common/validation/exercise-identity.js';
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

function canonicalObservationAlias(
  rawLabel: string,
  referenceKeys: readonly string[],
): string | null {
  const trimmed = rawLabel.trim();
  if (!trimmed) {
    return null;
  }
  const identity = exerciseIdentity(trimmed);
  if (identity.ambiguous) {
    return null;
  }
  if (referenceKeys.length > 0) {
    const resolved = exerciseKeyInReference(trimmed, referenceKeys);
    if (referenceKeys.includes(resolved) || resolved === 'sin identificar') {
      return resolved;
    }
    return null;
  }
  return identity.key;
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

export function automaticTranscriptionObservations(
  transcription: readonly TranscribedStep[],
): Phase1Observation[] {
  const observations = uncertainReadingObservations(transcription);
  const warnedContinuityPages = new Set<number>();
  const warnedLabels = new Set<string>();
  for (const step of transcription) {
    if (
      step.ownershipKind === 'UNASSIGNED_REVIEW' &&
      !step.continuityReviewFor &&
      !isUncertainStep(step) &&
      /^[a-z][.)]?$/iu.test(step.ejercicio.trim())
    ) {
      const label = JSON.stringify([step.pagina, step.ejercicio]);
      if (!warnedLabels.has(label)) {
        warnedLabels.add(label);
        observations.push({
          ejercicio: step.ejercicio,
          pagina: step.pagina,
          paso: step.paso,
          categoria: 'PROCEDIMIENTO_POR_REVISAR',
          detalle:
            'Verifica la letra del inciso en la hoja original. No se pudo vincular este bloque con un único ejercicio.',
        });
      }
      continue;
    }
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
        'Revisa el inicio de esta hoja. No se puede identificar el ejercicio con certeza.',
    });
  }
  return observations;
}

export function anchorModelObservations(
  transcription: readonly TranscribedStep[],
  proposed: readonly Phase1Observation[],
  referenceKeys: readonly string[] = [],
): Phase1Observation[] {
  const exactSources = new Map<string, TranscribedStep | null>();
  for (const step of transcription) {
    const exactKey = stepAnchorKey(step);
    exactSources.set(exactKey, exactSources.has(exactKey) ? null : step);
  }

  const byAliasAndPosition = new Map<string, TranscribedStep | null>();
  for (const step of transcription) {
    const alias = canonicalObservationAlias(step.ejercicio, referenceKeys);
    if (!alias) {
      continue;
    }
    const aliasKey = JSON.stringify([alias, step.pagina, step.paso]);
    byAliasAndPosition.set(
      aliasKey,
      byAliasAndPosition.has(aliasKey) ? null : step,
    );
  }

  const anchored: Phase1Observation[] = [];
  for (const observation of proposed) {
    if (!observation) {
      continue;
    }
    let matchedStep = exactSources.get(stepAnchorKey(observation)) ?? undefined;
    if (!matchedStep) {
      const obsAlias = canonicalObservationAlias(
        observation.ejercicio,
        referenceKeys,
      );
      if (obsAlias) {
        const aliasKey = JSON.stringify([
          obsAlias,
          observation.pagina,
          observation.paso,
        ]);
        matchedStep = byAliasAndPosition.get(aliasKey) ?? undefined;
      }
    }

    if (
      !matchedStep ||
      !isBoundedText(observation.detalle, 4000) ||
      !OBSERVATION_CATEGORIES.includes(observation.categoria)
    ) {
      continue;
    }

    if (!isUncertainStep(matchedStep)) {
      anchored.push({
        ejercicio: matchedStep.ejercicio,
        pagina: matchedStep.pagina,
        paso: matchedStep.paso,
        categoria: matchedStep.continuityReviewFor
          ? 'PROCEDIMIENTO_POR_REVISAR'
          : observation.categoria,
        detalle: observation.detalle.trim(),
      });
    }
  }

  return anchored;
}

export function combineObservations(
  transcription: readonly TranscribedStep[],
  anchored: readonly Phase1Observation[],
): Phase1Observation[] {
  const detailed = new Set(anchored.map(stepAnchorKey));
  return [
    ...automaticTranscriptionObservations(transcription).filter(
      warning => !detailed.has(stepAnchorKey(warning)),
    ),
    ...anchored,
  ];
}

export function anchorComparisonObservations(
  transcription: readonly TranscribedStep[],
  proposed: readonly Phase1Observation[],
  referenceKeys: readonly string[] = [],
): Phase1Observation[] {
  return combineObservations(
    transcription,
    anchorModelObservations(transcription, proposed, referenceKeys),
  );
}
