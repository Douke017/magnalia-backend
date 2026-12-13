import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
  type GenerateReportPdfOutput,
  type ReportPdfGeneratorPort,
} from '../application/ports/report-pdf-generator.port.js';
import { latexToRichTypst, type RichContent } from './latex-to-typst.js';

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
  status: 'CORRECTO' | 'INCORRECTO' | 'INCONCLUSO' | 'PENDIENTE' | null;
  points: number | null;
  maximum: number | null;
  reason: RichContent | null;
  readFormula: RichContent | null;
  expectedFormula: RichContent | null;
  observations: { category: string; detail: RichContent }[];
  procedure: { uncertain: boolean; content: RichContent | null }[];
}

function buildExerciseCards(input: GenerateReportPdfInput): ReportExerciseCard[] {
  const cards: ReportExerciseCard[] = [];
  const byKey = new Map<string, ReportExerciseCard>();

  const ensureCard = (rawLabel: string): ReportExerciseCard => {
    const key = exerciseIdentity(rawLabel).key || rawLabel.trim().toLowerCase();
    const existing = byKey.get(key);
    if (existing) return existing;
    const card: ReportExerciseCard = {
      label: formatExerciseLabel(rawLabel),
      status: null,
      points: null,
      maximum: null,
      reason: null,
      readFormula: null,
      expectedFormula: null,
      observations: [],
      procedure: [],
    };
    byKey.set(key, card);
    cards.push(card);
    return card;
  };

  if (input.assessment) {
    for (const item of input.assessment.items) {
      const card = ensureCard(item.ejercicio);
      card.label = formatExerciseLabel(item.ejercicio);
      card.status = item.estado;
      card.points = item.puntos;
      card.maximum = item.puntajeMaximo;
      card.reason = item.motivo ? latexToRichTypst(item.motivo, 'prose') : null;
      card.readFormula =
        item.resultadoLeido === null ? null : latexToRichTypst(item.resultadoLeido);
      card.expectedFormula =
        item.resultadoEsperado === null ? null : latexToRichTypst(item.resultadoEsperado);
    }
  }

  for (const step of input.transcription) {
    const card = ensureCard(step.ejercicio);
    card.procedure.push({
      uncertain: step.lectura === 'DUDOSA' || step.latex === null,
      content: step.latex === null ? null : latexToRichTypst(step.latex),
    });
  }

  for (const obs of input.observations) {
    const card = ensureCard(obs.ejercicio);
    const renderedDetail = latexToRichTypst(obs.detalle, 'prose');
    const alreadyDuplicate = card.observations.some(
      (existing) =>
        existing.category === obs.categoria &&
        JSON.stringify(existing.detail) === JSON.stringify(renderedDetail),
    );
    if (!alreadyDuplicate) {
      card.observations.push({
        category: obs.categoria,
        detail: renderedDetail,
      });
    }
  }

  return cards;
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
          estimatedScore: input.estimatedScore,
          issues: input.issues.map(formatFriendlyIssue),
          assessment: input.assessment
            ? {
                puntajeMaximo: input.assessment.puntajeMaximo,
                subtotal: input.assessment.subtotal,
                items: input.assessment.items.map((item) => ({
                  ejercicio: formatExerciseLabel(item.ejercicio),
                  estado: item.estado,
                  puntos: item.puntos,
                  puntajeMaximo: item.puntajeMaximo,
                })),
              }
            : null,
          exercises: buildExerciseCards(input),
          reference: input.reference.map(({ ejercicio: exercise, pasos: steps }) => ({
            label: formatExerciseLabel(exercise),
            lines: steps.map(({ latex }) => latexToRichTypst(latex)),
          })),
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
