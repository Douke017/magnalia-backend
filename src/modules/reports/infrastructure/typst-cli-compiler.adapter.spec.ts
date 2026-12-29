import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
} from '../application/ports/report-pdf-generator.port.js';
import { buildExerciseCards, TypstCliCompilerAdapter } from './typst-cli-compiler.adapter.js';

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

const continuationInput: GenerateReportPdfInput = {
  ...input,
  reference: [
    { ejercicio: '3a', pasos: [{ numero: 1, latex: '\\frac{1}{2}$' }] },
    { ejercicio: '3c', pasos: [{ numero: 1, latex: 'e^{2/3}$' }] },
  ],
  assessment: {
    referenciaVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1',
    cuadernilloVersion: input.version,
    puntajeMaximo: 5,
    subtotal: null,
    items: [{
      ejercicioId: 'id-3c', ejercicio: '3c', estado: 'PENDIENTE',
      motivo: 'Conserva el paso de simplificación. Verifica cómo llegaste al exponente.',
      resultadoEsperado: 'e^{2/3}$',
      resultadoLeido: 'e^{2/3} (pagina 2, paso 2, ejercicio Sin identificar; continuacion de pagina 1, ejercicio 3) c).',
      puntos: null, puntajeMaximo: 2,
      evidencia: { pagina: 2, paso: 2, ejercicio: 'Sin identificar' },
    }],
  },
  transcription: [
    { ejercicio: 'a)', pagina: 1, paso: 1, latex: '\\frac{1}{2}', lectura: 'LEGIBLE' },
    { ejercicio: '3) c', pagina: 1, paso: 2, latex: '\\begin{array}{l|r}1 & x \\\\ \\cline{2-2} 0 & 2 \\\\ \\hline 0 & 1\\end{array}', lectura: 'LEGIBLE' },
    { ejercicio: 'Sin identificar', pagina: 2, paso: 1, latex: 'Elige delta = varepsilon/3 y justifica cada transformación usando la definición del límite. '.repeat(7), lectura: 'LEGIBLE' },
    { ejercicio: 'Sin identificar', pagina: 2, paso: 2, latex: 'e^{2/3}', lectura: 'LEGIBLE' },
  ],
  observations: [{
    ejercicio: 'Sin identificar', pagina: 2, paso: 1, categoria: 'PROCEDIMIENTO_POR_REVISAR',
    detalle: 'Justifica la desigualdad con las hipótesis de la definición.',
  }],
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

  it('groups aliases and the anchored continuation with the assessed exercise', () => {
    const cards = buildExerciseCards(continuationInput);
    expect(cards.map((card) => card.label)).toEqual(['Ejercicio 3c', 'Ejercicio 3a']);
    expect(cards[0]).toMatchObject({
      procedure: [{ pagina: 1, paso: 2 }, { pagina: 2, paso: 1 }, { pagina: 2, paso: 2 }],
      observations: [{ pagina: 2, paso: 1 }],
      readFormula: { kind: 'math', items: expect.any(Array) as unknown },
    });
    expect(cards[0]?.readFormula).toEqual(cards[0]?.expectedFormula);

    const unassociated = buildExerciseCards({ ...continuationInput, assessment: null });
    expect(unassociated.some(({ label }) => label === 'Sin identificar')).toBe(true);
    const ambiguous = buildExerciseCards({
      ...continuationInput,
      reference: [...continuationInput.reference, { ejercicio: '4a', pasos: [] }],
    });
    expect(ambiguous.some(({ label }) => label === 'Ejercicio a)')).toBe(true);
  });

  it.runIf(Boolean(typst))('compiles arrays with rules and long material with real Typst', async () => {
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const output = await compiler.generate(continuationInput);
    expect(output.pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
  });

  const pdfToText = process.env['TEST_PDFTOTEXT_BIN'];
  it.runIf(Boolean(typst && pdfToText))('prints quotes, numbered cases and underlined division rows', async () => {
    const expressions = [
      String.raw`\text{Usar \"una\" se\~nal}\quad x^2`,
      String.raw`\textcircled{1}\lim_{x\to 1^-}\begin{cases} x & x<1 \\ 2 & x\ge 1 \end{cases}`,
      String.raw`\begin{array}{l|l} -x^2 & x^2 \\ \underline{-x^2+x+1} & 1 \\ \quad \quad x+1 & \end{array}`,
    ];
    const output = await new TypstCliCompilerAdapter(typst, 30_000, tempRoot).generate({
      ...input,
      transcription: expressions.map((latex, index) => ({
        ejercicio: '1', pagina: 1, paso: index + 1, latex, lectura: 'LEGIBLE' as const,
      })),
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    });
    expect(text).not.toContain('Fórmula pendiente');
    expect(text).toContain('Usar "una" señal');
    expect(text).toContain('①');
    expect(text).toContain('→');
  });

  it.runIf(Boolean(typst && pdfToText))('prints Spanish TeX accents in the reference and reading', async () => {
    const source = String.raw`\text{Demostraci\'on de la composici\'on}\quad x^2`;
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const output = await compiler.generate({
      ...input,
      reference: [{ ejercicio: '2', pasos: [{ numero: 1, latex: source }] }],
      transcription: [{ ejercicio: '2', pagina: 1, paso: 1, latex: source, lectura: 'LEGIBLE' }],
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    }).replace(/\s+/gu, ' ');
    expect(text.match(/Demostración de la composición/gu)).toHaveLength(2);
    expect(text).not.toContain(String.raw`\'o`);
    expect(text).not.toContain('Fórmula pendiente');
  });

  it.runIf(Boolean(typst && pdfToText))('prints logical conjunction and the arrows for one-sided limits', async () => {
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const expressions = [
      String.raw`u\neq 0 \wedge v\neq 0`,
      String.raw`\nearrow \lim_{x\to 1^-} f(x)`,
      String.raw`\searrow \lim_{x\to 1^+} f(x)`,
    ];
    const output = await compiler.generate({
      ...input,
      issues: [],
      transcription: expressions.map((latex, index) => ({
        ejercicio: '1', pagina: 1, paso: index + 1, latex, lectura: 'LEGIBLE' as const,
      })),
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    });
    expect(text).not.toContain('Fórmula pendiente');
    for (const symbol of ['∧', '↗', '↘']) expect(text).toContain(symbol);
  });

  it.runIf(Boolean(typst && pdfToText))('uses the full scale for provisional points and keeps unresolved answers under review', async () => {
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const items = [
      ['1', 4.2, 4.2], ['2', 4.2, 0], ['3a', 1.4, 1.4], ['3b', 1.4, null],
      ['3c', 1.4, null], ['4', 4.2, 4.2], ['5', 4.2, 4.2],
    ] as const;
    const output = await compiler.generate({
      ...input,
      assessment: {
        referenciaVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1',
        cuadernilloVersion: input.version,
        puntajeMaximo: 21,
        subtotal: { puntos: 14, puntajeMaximo: 18.2 },
        items: items.map(([ejercicio, puntajeMaximo, puntos]) => ({
          ejercicioId: 'item-' + ejercicio,
          ejercicio, puntajeMaximo, puntos,
          estado: puntos === null ? 'PENDIENTE' : puntos === 0 ? 'INCORRECTO' : 'CORRECTO',
          motivo: puntos === null ? 'Revisar el paso.' : 'Resultado verificado.',
          resultadoEsperado: null, resultadoLeido: null, evidencia: null,
        })),
      },
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    }).replace(/\s+/g, ' ');
    expect(text).toContain('Puntaje provisional · 14/21 puntos');
    expect(text).not.toMatch(/14\s*\/\s*18[.,]2/);
    expect(text).toContain('Ejercicio 2 Incorrecto 0');
    expect(text).toContain('Ejercicio 3b Requiere revisión 0 provisional');
    expect(text).toContain('Ejercicio 3c Requiere revisión 0 provisional');
  });

  it.runIf(Boolean(typst))('puts the persisted versions and evidence positions in the PDF', async () => {
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const base = { ...input, referenceVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1' };
    const original = await compiler.generate(base);
    const version = await compiler.generate({ ...base, version: 9 });
    const reference = await compiler.generate({ ...base, referenceVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b2' });
    const observation = await compiler.generate({
      ...base, observations: base.observations.map((entry) => ({ ...entry, pagina: 3, paso: 12 })),
    });
    const secondIdenticalObservation = await compiler.generate({
      ...base, observations: [...base.observations, { ...base.observations[0]!, pagina: 3, paso: 12 }],
    });
    expect(new Set([original, version, reference, observation, secondIdenticalObservation].map(({ sha256 }) => sha256)).size).toBe(5);
  });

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

it('keeps unassigned steps and their observations out of a numbered exercise in the PDF', () => {
  const cards = buildExerciseCards({
    ...input,
    assessment: null,
    transcription: [
      { pasoId:'a', ejercicioId:'two', ejercicio:'2', pagina:1, paso:1, latex:'x', lectura:'LEGIBLE' },
      { pasoId:'b', ejercicioId:null, ejercicio:'2', pagina:3, paso:2, latex:'y', lectura:'LEGIBLE' },
    ],
    observations: [
      { ejercicio:'2', pagina:3, paso:2, categoria:'PROCEDIMIENTO_POR_REVISAR', detalle:'Revisar.' },
    ],
  });
  expect(cards).toMatchObject([
    { label:'Ejercicio 2', observations:[], procedure:[{ pagina:1 }] },
    { label:'Por revisar · Hoja 3 · 2', observations:[{ pagina:3 }], procedure:[{ pagina:3 }] },
  ]);
});
