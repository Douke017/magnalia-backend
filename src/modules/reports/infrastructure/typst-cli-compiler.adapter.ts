import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
  type GenerateReportPdfOutput,
  type ReportPdfGeneratorPort,
} from '../application/ports/report-pdf-generator.port.js';
import {
  buildExerciseCards,
  formatExerciseLabel,
} from './report-exercise-cards.js';

export { buildExerciseCards } from './report-exercise-cards.js';

const run = promisify(execFile);
const template = new URL('./review-report.typ', import.meta.url);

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
          referenceVersion:
            input.referenceVersion ??
            input.assessment?.referenciaVersion ??
            null,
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
      const failure =
        error instanceof Error
          ? (error as Error & {
              code?: unknown;
              killed?: unknown;
              signal?: unknown;
            })
          : undefined;
      const code = failure?.code;
      const safeCode =
        code === 'ENOENT' ||
        code === 'ETIMEDOUT' ||
        code === 'EACCES' ||
        code === 'EPERM' ||
        code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? code
          : code === null &&
              failure?.killed === true &&
              failure.signal === 'SIGTERM'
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
