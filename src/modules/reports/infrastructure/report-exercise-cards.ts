import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import { cleanReadResult } from '../../../common/validation/read-result.js';
import {
  createReportStepRoutingIndex,
  type StepLocationSource,
} from '../../verification-harness/domain/exercise-partitioner.js';
import type { GenerateReportPdfInput } from '../application/ports/report-pdf-generator.port.js';
import { latexToReportContent, type RichContent } from './report-math.js';

export interface ReportExerciseCard {
  label: string;
  unassignedReview: boolean;
  status:
    | 'CORRECTO'
    | 'INCORRECTO'
    | 'INCONCLUSO'
    | 'PENDIENTE'
    | 'DOCENTE'
    | null;
  points: number | null;
  maximum: number | null;
  reason: RichContent | null;
  teacherFeedback: string | null;
  readFormula: RichContent | null;
  expectedFormula: RichContent | null;
  evidence: { pagina: number; paso: number; ejercicio?: string } | null;
  observations: {
    category: string;
    detail: RichContent;
    pagina: number;
    paso: number;
  }[];
  procedure: {
    uncertain: boolean;
    tone: 'error' | 'review' | null;
    content: RichContent | null;
    pagina: number;
    paso: number;
  }[];
}

export function formatExerciseLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'sin identificar') {
    return 'Sin identificar';
  }
  const stripped = trimmed
    .replace(/^(?:ejercicio|problema|inciso)(?:\s+|$)/iu, '')
    .trim();
  return stripped ? `Ejercicio ${stripped}` : 'Ejercicio';
}

function observationPriority(category: string): number {
  if (category === 'ERROR_SUSTENTADO') return 0;
  if (category === 'PROCEDIMIENTO_POR_REVISAR') return 1;
  if (category === 'DUDA_DE_LECTURA') return 2;
  return 3;
}

function numericPrefix(rawLabel: string): string | null {
  const key = exerciseIdentity(rawLabel).key;
  if (!key || key === 'sin identificar') return null;
  return /^(\d+)/u.exec(key)?.[1] ?? null;
}

export function buildExerciseCards(
  input: GenerateReportPdfInput,
): ReportExerciseCard[] {
  const assessmentItems = input.assessment?.items ?? [];
  const routing = createReportStepRoutingIndex({
    referenceLabels: input.reference.map((entry) => entry.ejercicio),
    assessmentItems,
    transcription: input.transcription,
  });

  const cards: ReportExerciseCard[] = [];
  const cardsByKey = new Map<string, ReportExerciseCard>();

  const ensureCard = (
    rawLabel: string,
    source?: StepLocationSource,
  ): ReportExerciseCard => {
    const resolved = routing.resolveTarget(rawLabel, source);
    const existing = cardsByKey.get(resolved.cardKey);
    if (existing) {
      return existing;
    }
    const label =
      resolved.unassignedReview && source
        ? `Por revisar · Hoja ${source.pagina} · ${
            resolved.continuityBoundary ? 'Continuidad sin confirmar' : rawLabel
          }`
        : formatExerciseLabel(resolved.displayKeyOrLabel);
    const card: ReportExerciseCard = {
      label,
      unassignedReview: resolved.unassignedReview,
      status: null,
      points: null,
      maximum: null,
      reason: null,
      teacherFeedback: null,
      readFormula: null,
      expectedFormula: null,
      evidence: null,
      observations: [],
      procedure: [],
    };
    cardsByKey.set(resolved.cardKey, card);
    cards.push(card);
    return card;
  };

  // A shared heading has no assessment item of its own. Place it once
  // in reading order, even if only the children exist in the reference.
  const sharedFamilies = new Set(
    routing.orderedTranscription.flatMap((step) =>
      step.ownershipKind === 'FAMILY_SHARED' && step.resolvedFamilyKey
        ? [step.resolvedFamilyKey]
        : [],
    ),
  );
  for (const item of assessmentItems) {
    const family = exerciseIdentity(item.ejercicio).parentKey;
    if (family && sharedFamilies.delete(family)) {
      const heading = ensureCard(family);
      heading.label = formatExerciseLabel(family) + ' · Planteamiento común';
    }
    const card = ensureCard(item.ejercicio);
    card.label = formatExerciseLabel(item.ejercicio);
    card.status = item.revisadoPorDocente ? 'DOCENTE' : item.estado;
    card.points = item.puntos;
    card.maximum = item.puntajeMaximo;
    card.evidence = item.evidencia;
    card.teacherFeedback = item.comentarioDocente ?? null;
    card.reason =
      !card.teacherFeedback && item.motivo
        ? latexToReportContent(item.motivo, 'prose')
        : null;
    const readResult = cleanReadResult(item.resultadoLeido);
    card.readFormula =
      readResult === null ? null : latexToReportContent(readResult);
    card.expectedFormula =
      item.resultadoEsperado === null
        ? null
        : latexToReportContent(item.resultadoEsperado);
  }

  const sourceLocations = new Map<object, string>();
  const reviewAnchorTarget = new Map<ReportExerciseCard, ReportExerciseCard>();
  let previousStepCard: ReportExerciseCard | null = null;

  for (const step of routing.orderedTranscription) {
    const card = ensureCard(step.ejercicio, step);
    if (card.unassignedReview && !reviewAnchorTarget.has(card)) {
      const prefix = numericPrefix(step.ejercicio);
      const prefixMatches = prefix
        ? cards.filter(
            (candidate) =>
              !candidate.unassignedReview &&
              numericPrefix(candidate.label) === prefix,
          )
        : [];
      const target: ReportExerciseCard | null = step.continuityReviewFor
        ? (cardsByKey.get(step.continuityReviewFor) ?? null)
        : (prefixMatches.at(-1) ?? previousStepCard);
      if (target && target !== card) {
        reviewAnchorTarget.set(card, target);
      }
    }
    const procedureEntry = {
      uncertain: step.lectura === 'DUDOSA' || step.latex === null,
      tone: null,
      content: step.latex === null ? null : latexToReportContent(step.latex),
      pagina: step.pagina,
      paso: step.paso,
    };
    card.procedure.push(procedureEntry);
    sourceLocations.set(
      procedureEntry,
      routing.locationKey(step.ejercicio, step),
    );
    previousStepCard = card;
  }

  for (const obs of input.observations) {
    const card = ensureCard(obs.ejercicio, obs);
    const renderedDetail = latexToReportContent(obs.detalle, 'prose');
    const obsLocation = routing.locationKey(obs.ejercicio, obs);
    const alreadyDuplicate = card.observations.some(
      (existing) =>
        sourceLocations.get(existing) === obsLocation &&
        existing.category === obs.categoria &&
        existing.pagina === obs.pagina &&
        existing.paso === obs.paso &&
        JSON.stringify(existing.detail) === JSON.stringify(renderedDetail),
    );
    if (!alreadyDuplicate) {
      const observationEntry = {
        category: obs.categoria,
        detail: renderedDetail,
        pagina: obs.pagina,
        paso: obs.paso,
      };
      card.observations.push(observationEntry);
      sourceLocations.set(observationEntry, obsLocation);
    }
  }

  for (const card of cards) {
    card.observations.sort(
      (left, right) =>
        left.pagina - right.pagina ||
        left.paso - right.paso ||
        observationPriority(left.category) -
          observationPriority(right.category),
    );
    for (const step of card.procedure) {
      const stepObs = card.observations.filter(
        (obs) => sourceLocations.get(obs) === sourceLocations.get(step),
      );
      if (stepObs.some((obs) => obs.category === 'ERROR_SUSTENTADO')) {
        step.tone = 'error';
      } else if (stepObs.length > 0 || step.uncertain) {
        step.tone = 'review';
      }
    }
  }

  const orderedCards = cards.filter((card) => !reviewAnchorTarget.has(card));
  for (const card of cards) {
    const anchorTarget = reviewAnchorTarget.get(card);
    if (!anchorTarget) continue;
    const targetIndex = orderedCards.indexOf(anchorTarget);
    if (targetIndex === -1) {
      orderedCards.push(card);
      continue;
    }
    let insertAt = targetIndex + 1;
    while (
      insertAt < orderedCards.length &&
      reviewAnchorTarget.get(orderedCards[insertAt]!) === anchorTarget
    ) {
      insertAt++;
    }
    orderedCards.splice(insertAt, 0, card);
  }

  return orderedCards;
}
