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
  it.runIf(Boolean(typst && pdfToText))('prints layout commands without exposing padding as a term', async () => {
    const expressions = [
      '\\begin{array}{l|r}x & y \\\\ \\cline{2-2}\\phantom{-987x^2}z&\\downarrow\\end{array}',
      "\\text{\\textquestiondown Cu\\'{a}l funci\\u00f3n? }\\therefore x\\dots",
      '\\odot \\Rightarrow y',
    ];
    const output = await new TypstCliCompilerAdapter(typst, 30_000, tempRoot).generate({
      ...input,
      transcription: expressions.map((latex, i) => ({
        ejercicio: '1', pagina: 1, paso: i + 1, latex, lectura: 'LEGIBLE' as const,
      })),
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    });
    expect(text).not.toMatch(/Fórmula pendiente|987|phantom/u);
    expect(text).toContain('¿Cuál función?');
    expect(text).toContain('↓');
    expect(text).toContain('⊙');
  });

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

  it.runIf(Boolean(typst && pdfToText))('prints Spanish TeX accents in the student reading and omits the reference solution giveaway', async () => {
    const source = String.raw`\text{Demostraci\'on de la composici\'on}\quad x^2`;
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const output = await compiler.generate({
      ...input,
      reference: [{ ejercicio: '2', pasos: [{ numero: 1, latex: String.raw`\text{Clave exclusiva de referencia}` }] }],
      transcription: [{ ejercicio: '2', pagina: 1, paso: 1, latex: source, lectura: 'LEGIBLE' }],
    });
    const text = execFileSync(pdfToText!, ['-layout', '-', '-'], {
      input: output.pdfBytes, encoding: 'utf8',
    }).replace(/\s+/gu, ' ');
    expect(text).toContain('Demostración de la composición');
    expect(text).not.toContain('Solución de referencia');
    expect(text).not.toContain('Clave exclusiva de referencia');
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

  it.runIf(Boolean(typst))('omits internal version numbers and UUIDs while deduplicating and ordering observations in the PDF', async () => {
    const compiler = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
    const base = { ...input, referenceVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1' };
    const original = await compiler.generate(base);
    const observation = await compiler.generate({
      ...base, observations: base.observations.map((entry) => ({ ...entry, pagina: 3, paso: 12 })),
    });
    const secondIdenticalObservation = await compiler.generate({
      ...base, observations: [...base.observations, { ...base.observations[0]!, pagina: 3, paso: 12 }],
    });
    expect(new Set([original, observation, secondIdenticalObservation].map(({ sha256 }) => sha256)).size).toBe(3);
    if (pdfToText) {
      const text = execFileSync(pdfToText, ['-layout', '-', '-'], {
        input: original.pdfBytes, encoding: 'utf8',
      });
      expect(text).not.toContain('Versión del cuadernillo');
      expect(text).not.toContain('Versión de referencia');
      expect(text).not.toContain('33f55ac0-1771-40ef-8a8c-cc4c976333b1');
      expect(text).not.toContain('Solución de referencia');
    }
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

it('keeps unassigned steps and their observations out of a numbered exercise and orders them next to their exercise group', () => {
  const cards = buildExerciseCards({
    ...input,
    reference: [
      { ejercicio: '3a', pasos: [] },
      { ejercicio: '3c', pasos: [] },
      { ejercicio: '4', pasos: [] },
    ],
    assessment: {
      referenciaVersion: '33f55ac0-1771-40ef-8a8c-cc4c976333b1',
      cuadernilloVersion: 1,
      puntajeMaximo: 10,
      subtotal: null,
      items: [
        { ejercicioId: '3a', ejercicio: '3a', estado: 'CORRECTO', puntos: 2, puntajeMaximo: 2, motivo: 'Verificado.', resultadoEsperado: null, resultadoLeido: null, evidencia: null },
        { ejercicioId: '3c', ejercicio: '3c', estado: 'CORRECTO', puntos: 2, puntajeMaximo: 2, motivo: 'Verificado.', resultadoEsperado: null, resultadoLeido: null, evidencia: null },
        { ejercicioId: '4', ejercicio: '4', estado: 'CORRECTO', puntos: 6, puntajeMaximo: 6, motivo: 'Verificado.', resultadoEsperado: null, resultadoLeido: null, evidencia: null },
      ],
    },
    transcription: [
      { pasoId: 'p1', ejercicioId: null, ejercicio: '3', pagina: 1, paso: 4, latex: 'x', lectura: 'LEGIBLE' },
      { pasoId: 'p1b', ejercicioId: null, ejercicio: '3', pagina: 1, paso: 5, latex: 'x^2', lectura: 'LEGIBLE' },
      { pasoId: 'p2', ejercicioId: null, ejercicio: 'Sin identificar', pagina: 2, paso: 1, latex: 'y', lectura: 'LEGIBLE' },
      { pasoId: 'p3', ejercicioId: '4', ejercicio: '4', pagina: 2, paso: 5, latex: 'z', lectura: 'LEGIBLE' },
    ],
    observations: [
      { ejercicio: '3', pagina: 1, paso: 5, categoria: 'ERROR_SUSTENTADO', detalle: 'Segundo.' },
      { ejercicio: '3', pagina: 1, paso: 4, categoria: 'ERROR_SUSTENTADO', detalle: 'Primero.' },
    ],
  });
  expect(cards.map((c) => c.label)).toEqual([
    'Ejercicio 3a',
    'Ejercicio 3c',
    'Por revisar · Hoja 1 · 3',
    'Por revisar · Hoja 2 · Sin identificar',
    'Ejercicio 4',
  ]);
  expect(cards[2]?.observations.map((o) => o.paso)).toEqual([4, 5]);
});

it('keeps aliases in manuscript order and highlights only the exact source of an observation', () => {
  const cards = buildExerciseCards({
    ...continuationInput,
    transcription: [
      { pasoId:'p1', ejercicioId:'id-3c', ejercicio:'c', pagina:2, paso:1, latex:'x', lectura:'LEGIBLE' },
      { pasoId:'p2', ejercicioId:'id-3c', ejercicio:'c', pagina:2, paso:2, latex:'y', lectura:'LEGIBLE' },
      { pasoId:'p3', ejercicioId:'id-3c', ejercicio:'Sin identificar', pagina:2, paso:1, latex:'z', lectura:'LEGIBLE' },
    ],
    observations: [
      { ejercicio:'Sin identificar', pagina:2, paso:1, categoria:'ERROR_SUSTENTADO', detalle:'Verifica el signo.' },
    ],
  });
  expect(cards).toHaveLength(1);
  expect(cards[0]?.label).toBe('Ejercicio 3c');
  expect(cards[0]?.procedure.map(step => [step.paso,step.tone])).toEqual([
    [1,null],[2,null],[1,'error'],
  ]);
});

it('keeps an ambiguous continuation together without attaching it to a completed exercise', () => {
  const cards = buildExerciseCards({
    ...input,
    reference: ['2', '4', '5'].map(ejercicio => ({ ejercicio, pasos: [] })),
    transcription: [
      { ejercicio: '2', pagina: 1, paso: 1, latex: 'x', lectura: 'LEGIBLE' },
      { ejercicio: '4', pagina: 2, paso: 1, latex: 'y', lectura: 'LEGIBLE' },
      { ejercicio: '2', pagina: 3, paso: 2, latex: 'a', lectura: 'LEGIBLE', continuityReviewFor: '4' },
      { ejercicio: '3', pagina: 3, paso: 1, latex: 'b', lectura: 'LEGIBLE', continuityReviewFor: '4' },
      { ejercicio: '5', pagina: 3, paso: 1, latex: 'z', lectura: 'LEGIBLE' },
    ],
    observations: [
      { ejercicio: '2', pagina: 3, paso: 2, categoria: 'PROCEDIMIENTO_POR_REVISAR', detalle: 'Revisa el inciso.' },
    ],
  });
  expect(cards.map(card => card.label)).toEqual([
    'Ejercicio 2', 'Ejercicio 4', 'Por revisar · Hoja 3 · Continuidad sin confirmar', 'Ejercicio 5',
  ]);
  expect(cards[0]?.observations).toEqual([]);
  expect(cards[2]?.points).toBeNull();
  expect(cards[2]?.procedure.map(step => step.tone)).toEqual(['review', null]);
});

it('places persisted common work before the first child without awarding it points', () => {
  const cards = buildExerciseCards({
    ...continuationInput,
    transcription: [
      { pasoId:'p0', ejercicioId:null, ownershipKind:'FAMILY_SHARED', resolvedFamilyKey:'3', ejercicio:'3', pagina:1, paso:1, latex:'x', lectura:'LEGIBLE' },
      { pasoId:'p1', ejercicioId:'id-3c', ejercicio:'c', pagina:1, paso:2, latex:'y', lectura:'LEGIBLE' },
    ],
    observations: [],
  });
  expect(cards.map(card => card.label)).toEqual(['Ejercicio 3 · Planteamiento común', 'Ejercicio 3c']);
  expect(cards[0]).toMatchObject({unassignedReview:false, points:null, maximum:null, status:null, procedure:[{paso:1}]});
  expect(cards[1]?.procedure).toMatchObject([{paso:2}]);
});
