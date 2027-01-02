import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { exerciseIdentity, exerciseKeyInReference } from '../../../common/validation/exercise-identity.js';
import { cleanReadResult } from '../../../common/validation/read-result.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
  type GenerateReportPdfOutput,
  type ReportPdfGeneratorPort,
} from '../application/ports/report-pdf-generator.port.js';
import { latexToReportContent, type RichContent } from './report-math.js';

const run = promisify(execFile);
const template = new URL('./review-report.typ', import.meta.url);

function formatExerciseLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'sin identificar') return 'Sin identificar';
  const stripped = trimmed.replace(/^(?:ejercicio|problema|inciso)(?:\s+|$)/iu, '').trim();
  return stripped ? `Ejercicio ${stripped}` : 'Ejercicio';
}

function formatFriendlyIssue(issue: { codigo: string; mensaje: string }) {
  if (issue.codigo === 'LECTURA_DUDOSA') {
    return {
      title: 'Revisión visual recomendada',
      message:
        'Algunos trazos del manuscrito presentaron lectura dudosa. Revisa los ejercicios señalados antes de confirmar la calificación final.',
    };
  }
  return {
    title: 'Aviso de revisión',
    message: issue.mensaje,
  };
}

interface ReportExerciseCard {
  label: string;
  unassignedReview: boolean;
  status: 'CORRECTO' | 'INCORRECTO' | 'INCONCLUSO' | 'PENDIENTE' | 'DOCENTE' | null;
  points: number | null;
  maximum: number | null;
  reason: RichContent | null;
  teacherFeedback: string | null;
  readFormula: RichContent | null;
  expectedFormula: RichContent | null;
  evidence: { pagina: number; paso: number; ejercicio?: string } | null;
  observations: { category: string; detail: RichContent; pagina: number; paso: number }[];
  procedure: {
    uncertain: boolean;
    tone: 'error' | 'review' | null;
    content: RichContent | null;
    pagina: number;
    paso: number;
  }[];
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

export function buildExerciseCards(input: GenerateReportPdfInput): ReportExerciseCard[] {
  const cards: ReportExerciseCard[] = [];
  const byKey = new Map<string, ReportExerciseCard>();
  const referenceKeys = [...new Set(
    [...input.reference, ...(input.assessment?.items ?? [])].map(
      ({ ejercicio }) => exerciseIdentity(ejercicio).key,
    ),
  )];
  const continuationAnchors = new Map<string, string | null>();
  const continuations = new Map<string, string>();
  const anchor = ({ pagina, paso }: { pagina: number; paso: number }) => [pagina, paso].join(':');
  const assessmentItems = input.assessment?.items ?? [];
  // Unassigned rows keep the handwritten label for lookup. It is not an exercise ID.
  const location = (label: string, source: { pagina: number; paso: number }) =>
    JSON.stringify([label, source.pagina, source.paso]);
  const unassigned = new Set(input.transcription
    .filter(step => step.continuityReviewFor || (step.pasoId && step.ejercicioId === null))
    .map(step => location(step.ejercicio, step)));

  for (const item of assessmentItems) {
    const evidence = item.evidencia;
    if (!evidence?.ejercicio || exerciseIdentity(evidence.ejercicio).key !== 'sin identificar') continue;
    const matches = input.transcription.filter(
      (step) => anchor(step) === anchor(evidence) && exerciseIdentity(step.ejercicio).key === 'sin identificar',
    );
    if (matches.length !== 1) continue;
    const key = exerciseKeyInReference(item.ejercicio, referenceKeys);
    const position = anchor(evidence);
    const previous = continuationAnchors.get(position);
    continuationAnchors.set(position, previous === undefined || previous === key ? key : null);
  }
  const steps = [...input.transcription].sort(
    (left, right) => left.pagina - right.pagina || left.paso - right.paso,
  );
  let unlabelled: typeof steps = [];
  const assignContinuation = () => {
    const links = new Set(unlabelled.flatMap((step) => {
      const key = continuationAnchors.get(anchor(step));
      return key === undefined ? [] : [key];
    }));
    const key = links.values().next().value;
    if (links.size === 1 && key) {
      for (const step of unlabelled) continuations.set(anchor(step), key);
    }
    unlabelled = [];
  };
  for (const step of steps) {
    const previous = unlabelled.at(-1);
    if (previous && (step.pagina !== previous.pagina || step.paso !== previous.paso + 1 ||
      previous.marcaCierre === 'LIMITE_VISIBLE')) assignContinuation();
    if (exerciseIdentity(step.ejercicio).key === 'sin identificar' &&
        !unassigned.has(location(step.ejercicio, step))) unlabelled.push(step);
    else assignContinuation();
  }
  assignContinuation();

  const ensureCard = (rawLabel: string, source?: { pagina: number; paso: number }): ReportExerciseCard => {
    const labelKey = exerciseKeyInReference(rawLabel, referenceKeys);
    const needsReview = source && unassigned.has(location(rawLabel, source));
    const key = needsReview ? JSON.stringify(['review', source.pagina, rawLabel]) :
      (source && labelKey === 'sin identificar' ? continuations.get(anchor(source)) : null) ?? labelKey;
    const existing = byKey.get(key);
    if (existing) return existing;
    const card: ReportExerciseCard = {
      label: needsReview
        ? 'Por revisar · Hoja ' + source.pagina + ' · ' + rawLabel
        : formatExerciseLabel(referenceKeys.includes(key) ? key : rawLabel),
      unassignedReview: Boolean(needsReview),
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
    byKey.set(key, card);
    cards.push(card);
    return card;
  };

  for (const item of assessmentItems) {
    const card = ensureCard(item.ejercicio);
    card.label = formatExerciseLabel(item.ejercicio);
    card.status = item.revisadoPorDocente ? 'DOCENTE' : item.estado;
    card.points = item.puntos;
    card.maximum = item.puntajeMaximo;
    card.evidence = item.evidencia;
    card.teacherFeedback = item.comentarioDocente ?? null;
    card.reason = !card.teacherFeedback && item.motivo ? latexToReportContent(item.motivo, 'prose') : null;
    const readResult = cleanReadResult(item.resultadoLeido);
    card.readFormula = readResult === null ? null : latexToReportContent(readResult);
    card.expectedFormula =
      item.resultadoEsperado === null ? null : latexToReportContent(item.resultadoEsperado);
  }

  const reviewAnchorTarget = new Map<ReportExerciseCard, ReportExerciseCard>();
  let previousStepCard: ReportExerciseCard | null = null;

  for (const step of steps) {
    const card = ensureCard(step.ejercicio, step);
    if (card.unassignedReview && !reviewAnchorTarget.has(card)) {
      const prefix = numericPrefix(step.ejercicio);
      const prefixMatches = prefix
        ? cards.filter((c) => !c.unassignedReview && numericPrefix(c.label) === prefix)
        : [];
      const target: ReportExerciseCard | null = prefixMatches.at(-1) ?? previousStepCard;
      if (target && target !== card) {
        reviewAnchorTarget.set(card, target);
      }
    }
    card.procedure.push({
      uncertain: step.lectura === 'DUDOSA' || step.latex === null,
      tone: null,
      content: step.latex === null ? null : latexToReportContent(step.latex),
      pagina: step.pagina,
      paso: step.paso,
    });
    previousStepCard = card;
  }

  for (const obs of input.observations) {
    const card = ensureCard(obs.ejercicio, obs);
    const renderedDetail = latexToReportContent(obs.detalle, 'prose');
    const alreadyDuplicate = card.observations.some(
      (existing) =>
        existing.category === obs.categoria &&
        existing.pagina === obs.pagina &&
        existing.paso === obs.paso &&
        JSON.stringify(existing.detail) === JSON.stringify(renderedDetail),
    );
    if (!alreadyDuplicate) {
      card.observations.push({
        category: obs.categoria,
        detail: renderedDetail,
        pagina: obs.pagina,
        paso: obs.paso,
      });
    }
  }

  for (const card of cards) {
    card.observations.sort(
      (left, right) =>
        left.pagina - right.pagina ||
        left.paso - right.paso ||
        observationPriority(left.category) - observationPriority(right.category),
    );
    for (const step of card.procedure) {
      const stepObs = card.observations.filter(
        (obs) => obs.pagina === step.pagina && obs.paso === step.paso,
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

export class TypstCliCompilerAdapter implements ReportPdfGeneratorPort {
  constructor(
    private readonly executable = 'typst',
    private readonly timeoutMs = 30_000,
    private readonly tempRoot = tmpdir(),
  ) {}

  async generate(
    input: GenerateReportPdfInput,
  ): Promise<GenerateReportPdfOutput> {
    try {
      const root = await mkdtemp(join(this.tempRoot, 'magnalia-typst-'));
      try {
        const main = join(root, 'report.typ');
        const target = join(root, 'report.pdf');
        const data = {
          section: input.section,
          exam: input.exam,
          student: input.student,
          version: input.version,
          referenceVersion: input.referenceVersion ?? input.assessment?.referenciaVersion ?? null,
          estimatedScore: input.estimatedScore,
          issues: input.issues.map(formatFriendlyIssue),
          assessment: input.assessment
            ? {
                puntajeMaximo: input.assessment.puntajeMaximo,
                subtotal: input.assessment.subtotal,
                items: input.assessment.items.map((item) => ({
                  ejercicio: formatExerciseLabel(item.ejercicio),
                  estado: item.revisadoPorDocente ? 'DOCENTE' : item.estado,
                  puntos: item.puntos,
                  puntajeMaximo: item.puntajeMaximo,
                })),
              }
            : null,
          exercises: buildExerciseCards(input),
        };

        await copyFile(template, main);
        await writeFile(join(root, 'data.json'), JSON.stringify(data), {
          mode: 0o600,
        });
        await run(
          this.executable,
          ['compile', '--root', root, '--ignore-system-fonts', main, target],
          {
            cwd: root,
            timeout: this.timeoutMs,
            maxBuffer: 256 * 1024,
            windowsHide: true,
          },
        );

        const pdfBytes = await readFile(target);
        if (
          pdfBytes.subarray(0, 5).toString('ascii') !== '%PDF-' ||
          !pdfBytes.subarray(-32).toString('ascii').trimEnd().endsWith('%%EOF')
        ) {
          throw new ReportCompilationError();
        }

        return {
          pdfBytes,
          sha256: createHash('sha256').update(pdfBytes).digest('hex'),
          sizeBytes: pdfBytes.length,
        };
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (error) {
      const failure = error instanceof Error
        ? error as Error & { code?: unknown; killed?: unknown; signal?: unknown }
        : undefined;
      const code = failure?.code;
      const safeCode =
        code === 'ENOENT' || code === 'ETIMEDOUT' || code === 'EACCES' ||
        code === 'EPERM' || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? code
          : code === null && failure?.killed === true && failure.signal === 'SIGTERM'
            ? 'ETIMEDOUT'
            : undefined;
      SafeLogger.warn({
        operation: 'worker.report',
        event: 'typst_compilation_failed',
        ...(safeCode === undefined ? {} : { code: safeCode }),
        ...(typeof code === 'number' && Number.isSafeInteger(code)
          ? { exitCode: code }
          : {}),
      });
      throw new ReportCompilationError();
    }
  }
}
