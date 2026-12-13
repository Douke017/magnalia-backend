import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
} from '../application/ports/report-pdf-generator.port.js';
import { TypstCliCompilerAdapter } from './typst-cli-compiler.adapter.js';

const input: GenerateReportPdfInput = {
  bookletId: '340ff620-930c-4242-ae7c-f95f131331bc',
  version: 2,
  section: {
    subjectCode: 'MAT-123',
    subjectName: 'Investigación Operativa',
    termPeriod: '2026-2',
    designation: 'Paralelo 1',
  },
  exam: { title: 'Optimización lineal', maximumScore: 100 },
  student: {
    name: 'Estudiante de prueba',
    email: 'estudiante@ejemplo.edu',
  },
  reference: [
    {
      ejercicio: '1',
      pasos: [
        { numero: 1, latex: String.raw`\frac{x_i^2}{\alpha} \leq 3` },
        { numero: 2, latex: String.raw`\begin{bmatrix}1&2\\3&4\end{bmatrix}` },
        { numero: 3, latex: String.raw`\left.\frac{x^3}{3}\right|_0^1` },
      ],
    },
  ],
  transcription: [
    {
      ejercicio: '1',
      pagina: 1,
      paso: 1,
      latex: String.raw`\text{Método alternativo}`,
      lectura: 'LEGIBLE',
    },
    { ejercicio: '1', pagina: 2, paso: 2, latex: null, lectura: 'DUDOSA' },
    {
      ejercicio: '2',
      pagina: 2,
      paso: 1,
      latex: '#read("fuera.txt")',
      lectura: 'LEGIBLE',
    },
  ],
  observations: [
    {
      ejercicio: '1',
      pagina: 1,
      paso: 1,
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
      detalle: 'Verificar la sustitución.',
    },
  ],
  estimatedScore: null,
  issues: [],
};

describe('Typst CLI compiler', () => {
  let tempRoot: string;
  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'magnalia-typst-spec-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('raises a typed error and removes temporary files when the executable is missing', async () => {
    const compiler = new TypstCliCompilerAdapter(
      join(tempRoot, 'typst-inexistente'),
      3_000,
      tempRoot,
    );
    const log = vi.spyOn(SafeLogger, 'warn').mockImplementation(() => {});
    try {
      await expect(compiler.generate(input)).rejects.toThrow(
        ReportCompilationError,
      );
      expect(log.mock.calls).toEqual([[{
        operation: 'worker.report',
        event: 'typst_compilation_failed',
        code: 'ENOENT',
      }]]);
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it('terminates the process on timeout and removes temporary files', async () => {
    const compiler = new TypstCliCompilerAdapter(
      process.execPath,
      1,
      tempRoot,
    );
    await expect(compiler.generate(input)).rejects.toThrow(
      ReportCompilationError,
    );
    expect(await readdir(tempRoot)).toEqual([]);
  });

  const typst = process.env['TEST_TYPST_BIN'];

  it.runIf(Boolean(typst)).each([
    { estimatedScore: 0, assessment: { puntajeMaximo: 10 }, scenario: 'a persisted zero' },
    { estimatedScore: null, assessment: { puntajeMaximo: null }, scenario: 'a persisted absent scale' },
    { estimatedScore: null, assessment: null, scenario: 'a historical report without assessment' },
  ])(
    'compiles with real Typst for $scenario',
    async ({ estimatedScore, assessment }) => {
      const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
      const output = await compiler.generate({
        ...input,
        estimatedScore,
        assessment: assessment && {
          referenciaVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1',
          cuadernilloVersion: input.version,
          puntajeMaximo: assessment.puntajeMaximo,
          items: [],
          subtotal: null,
        },
        issues:
          estimatedScore === null
            ? [
                {
                  codigo: 'LECTURA_DUDOSA',
                  mensaje: 'El ejercicio requiere revisión.',
                  reintentable: false,
                },
              ]
            : [],
      });

      expect(output.pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(output.sizeBytes).toBe(output.pdfBytes.length);
      expect(output.sha256).toBe(
        createHash('sha256').update(output.pdfBytes).digest('hex'),
      );
      expect(await readdir(tempRoot)).toEqual([]);
    },
  );
});
