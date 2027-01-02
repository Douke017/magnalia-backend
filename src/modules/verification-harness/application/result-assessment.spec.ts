import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type {
  ReferenceEntry,
  ResultCriterion,
} from '../../exams/application/types/exams.types.js';
import type { ModelItemVerdict } from './ports/verification.port.js';
import { assessBookletResults } from './result-assessment.js';
import type { TranscribedStep } from '../domain/booklet-evaluation.types.js';

function entry(
  ejercicio: string,
  criterioResultado: ResultCriterion | null,
  ejercicioId = `id-${ejercicio}`,
): ReferenceEntry {
  const { key, parentKey } = exerciseIdentity(ejercicio);
  return {
    ejercicioId,
    ejercicio,
    claveEjercicio: key,
    clavePadre: parentKey,
    pasos: [{ numero: 1, latex: '1=1' }],
    criterioResultado,
  };
}

describe('Result assessment integrity and all-or-nothing scoring', () => {
  const baseInput = {
    referenceId: '11111111-1111-4111-8111-111111111111',
    version: 1,
    maximum: 20,
    completePages: true,
  };

  it('uses the physical step to detect a later review under an equivalent label', () => {
    const anchor = { ejercicio: '3a', pagina: 1, paso: 1 };
    const result = assessBookletResults({
      ...baseInput,
      reference: [entry('3a', { resultadoEsperado: 'x=2', puntajeMaximo: 20 })],
      transcription: [
        { ...anchor, latex: 'x=2', lectura: 'LEGIBLE' },
        { ...anchor, ejercicio: '3 (a)', paso: 2, latex: 'x=-2', lectura: 'LEGIBLE' },
      ],
      verdicts: [{ ejercicioId: 'id-3a', estado: 'CORRECTO', motivo: 'Coincide.', resultadoLeido: 'x=2', evidencia: anchor }],
      observations: [{ ...anchor, paso: 2, categoria: 'PROCEDIMIENTO_POR_REVISAR', detalle: 'Revisar el signo.' }],
    });
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, evidencia: { ejercicio: '3 (a)', paso: 2 },
    });
  });

  it('blocks a correct verdict contradicted by an error using an equivalent label', () => {
    const anchor = { ejercicio: '3a', pagina: 1, paso: 1 };
    const result = assessBookletResults({
      ...baseInput,
      reference: [entry('3a', { resultadoEsperado: 'x=2', puntajeMaximo: 20 })],
      transcription: [{ ...anchor, ejercicio: '3 (a)', latex: 'x=2', lectura: 'LEGIBLE' }],
      verdicts: [{ ejercicioId: 'id-3a', estado: 'CORRECTO', motivo: 'Coincide.', resultadoLeido: 'x=2', evidencia: anchor }],
      observations: [{ ...anchor, categoria: 'ERROR_SUSTENTADO', detalle: 'Signo incorrecto.' }],
    });
    expect(result.assessment.items[0]).toMatchObject({ estado: 'PENDIENTE', puntos: null });
    expect(result.total).toBeNull();
  });

  it('scores all-or-nothing across arbitrary exact-science subjects (Calculus, Linear Algebra, Simplex)', () => {
    const reference = [
      entry('1', {
        resultadoEsperado: '\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}',
        puntajeMaximo: 8,
      }),
      entry('2', {
        resultadoEsperado: 'Z_{max} = 42, x_1 = 4, x_2 = 6',
        puntajeMaximo: 7,
      }),
      entry('3', {
        resultadoEsperado: 'Demostración por inducción matemática',
        puntajeMaximo: 5,
      }),
    ];
    const transcription: TranscribedStep[] = [
      {
        ejercicio: '1',
        pagina: 1,
        paso: 3,
        latex: 'A^{-1}A = I_2 = \\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}',
        lectura: 'LEGIBLE',
      },
      {
        ejercicio: '2',
        pagina: 2,
        paso: 5,
        latex: 'Z_{max} = 40',
        lectura: 'LEGIBLE',
        marcaCierre: 'RESPUESTA',
      },
      {
        ejercicio: '3',
        pagina: 3,
        paso: 2,
        latex: 'n=1 \\implies 1=1',
        lectura: 'LEGIBLE',
      },
    ];
    const verdicts: ModelItemVerdict[] = [
      {
        ejercicioId: 'id-1',
        estado: 'CORRECTO',
        motivo: 'Matriz identidad equivalente.',
        resultadoLeido: transcription[0]!.latex,
        evidencia: { pagina: 1, paso: 3, ejercicio: '1' },
      },
      {
        ejercicioId: 'id-2',
        estado: 'INCORRECTO',
        motivo: 'El valor óptimo difiere del esperado.',
        resultadoLeido: 'Z_{max} = 40',
        evidencia: { pagina: 2, paso: 5, ejercicio: '2' },
      },
      {
        ejercicioId: 'id-3',
        estado: 'INCONCLUSO',
        motivo: 'Solo verificó el caso base sin paso inductivo.',
        resultadoLeido: transcription[2]!.latex,
        evidencia: { pagina: 3, paso: 2, ejercicio: '3' },
      },
    ];

    const { assessment, total } = assessBookletResults({
      ...baseInput,
      reference,
      transcription,
      verdicts,
    });

    expect(total).toBe(8);
    expect(assessment.subtotal).toEqual({ puntos: 8, puntajeMaximo: 20 });
    expect(assessment.items.map((i) => [i.ejercicio, i.estado, i.puntos])).toEqual([
      ['1', 'CORRECTO', 8],
      ['2', 'INCORRECTO', 0],
      ['3', 'INCONCLUSO', 0],
    ]);
  });

  it('degrades to PENDIENTE when the model cites a non-existent step or a DUDOSA step', () => {
    const reference = [
      entry('1', { resultadoEsperado: '\\det(A) = 5', puntajeMaximo: 10 }),
      entry('2', { resultadoEsperado: 'x = 3', puntajeMaximo: 10 }),
    ];
    const transcription: TranscribedStep[] = [
      { ejercicio: '1', pagina: 1, paso: 1, latex: 'det(A)=5', lectura: 'LEGIBLE' },
      { ejercicio: '2', pagina: 1, paso: 2, latex: null, lectura: 'DUDOSA' },
    ];
    const verdicts: ModelItemVerdict[] = [
      {
        ejercicioId: 'id-1',
        estado: 'CORRECTO',
        motivo: 'Correcto.',
        resultadoLeido: '5',
        evidencia: { pagina: 9, paso: 99 }, // hallucinated anchor
      },
      {
        ejercicioId: 'id-2',
        estado: 'CORRECTO',
        motivo: 'Correcto.',
        resultadoLeido: '3',
        evidencia: { pagina: 1, paso: 2, ejercicio: '2' }, // DUDOSA step
      },
    ];

    const { assessment, total } = assessBookletResults({
      ...baseInput,
      reference,
      transcription,
      verdicts,
    });

    expect(total).toBeNull();
    expect(assessment.subtotal).toBeNull();
    expect(assessment.items[0]).toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: null });
    expect(assessment.items[1]).toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 1, paso: 2 } });
  });

  it('keeps points null when puntajeMaximo is missing and excludes parent grouping headings', () => {
    const reference = [
      entry('3', null),
      entry('3a', { resultadoEsperado: '1', puntajeMaximo: null }),
      entry('3b', { resultadoEsperado: '1/2', puntajeMaximo: 5 }),
    ];
    const transcription: TranscribedStep[] = [
      { ejercicio: '3a', pagina: 1, paso: 1, latex: '1', lectura: 'LEGIBLE' },
      { ejercicio: '3b', pagina: 1, paso: 2, latex: '1/2', lectura: 'LEGIBLE' },
    ];
    const verdicts: ModelItemVerdict[] = [
      {
        ejercicioId: 'id-3a',
        estado: 'CORRECTO',
        motivo: 'Equivalente.',
        resultadoLeido: '1',
        evidencia: { pagina: 1, paso: 1, ejercicio: '3a' },
      },
      {
        ejercicioId: 'id-3b',
        estado: 'CORRECTO',
        motivo: 'Equivalente.',
        resultadoLeido: '1/2',
        evidencia: { pagina: 1, paso: 2, ejercicio: '3b' },
      },
    ];

    const { assessment, total } = assessBookletResults({
      ...baseInput,
      reference,
      transcription,
      verdicts,
    });

    expect(assessment.items).toHaveLength(2);
    expect(assessment.items[0]).toMatchObject({ ejercicio: '3a', estado: 'CORRECTO', puntos: null, puntajeMaximo: null });
    expect(assessment.items[1]).toMatchObject({ ejercicio: '3b', estado: 'CORRECTO', puntos: 5, puntajeMaximo: 5 });
    expect(assessment.subtotal).toEqual({ puntos: 5, puntajeMaximo: 5 });
    expect(total).toBeNull();
  });

  const criterion = { resultadoEsperado: 'x=1', puntajeMaximo: 2 };
  const answer: TranscribedStep = {
    ejercicio: '3 (a)', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1', marcaCierre: 'RESPUESTA',
  };
  const verdict: ModelItemVerdict = {
    ejercicioId: 'id-3a', estado: 'CORRECTO', motivo: 'Resultado correcto.', resultadoLeido: 'x=1',
    evidencia: { ejercicio: '3.a', pagina: 1, paso: 1 },
  };
  function score(transcription: TranscribedStep[], verdicts = [verdict], completePages = true) {
    return assessBookletResults({
      ...baseInput, completePages, transcription, verdicts, maximum: 2,
      reference: [entry('3a', criterion)],
    });
  }

  it('scores a lone letter only with a unique reference and a single legible anchor', () => {
    const localStep = { ...answer, ejercicio: 'a' };
    const localVerdict = { ...verdict, evidencia: { pagina: 1, paso: 1, ejercicio: 'a' } };
    expect(score([localStep], [localVerdict]).total).toBe(2);
    expect(score([localStep, answer], [localVerdict]).total).toBeNull();
    expect(score([{ ...localStep, lectura: 'DUDOSA', latex: null }], [localVerdict]).total).toBeNull();
    const { assessment } = assessBookletResults({
      ...baseInput,
      reference: [entry('3a', criterion), entry('4a', criterion)],
      transcription: [localStep],
      verdicts: [localVerdict],
    });
    expect(assessment.items[0]?.estado).toBe('PENDIENTE');
  });

  it('only accepts unique cited evidence for the assessed exercise', () => {
    expect(score([answer]).total).toBe(2);
    expect(score([{ ...answer, ejercicio: '3b' }]).total).toBeNull();
    expect(score([answer], [{ ...verdict, evidencia: { pagina: 1, paso: 1 } }]).total).toBeNull();
    expect(score([answer, { ...answer, ejercicio: '3a' }]).total).toBeNull();
    expect(score([answer], [verdict, { ...verdict, estado: 'INCORRECTO' }]).total).toBeNull();
  });

  it('accepts consolidated multi-step results and cleaned LaTeX labels like Ejercicio 5\\text{)}', () => {
    const reference = [
      entry('1', { resultadoEsperado: '(f\\circ g)(x)=\\frac{2x^2+6x+5}{x^2+3x+2}, Dom=\\mathbb{R}\\setminus\\{-2,-1\\}', puntajeMaximo: 3.5 }),
      entry('5', { resultadoEsperado: 'a=-5, b=-16', puntajeMaximo: 4.5 }),
    ];
    const transcription: TranscribedStep[] = [
      { ejercicio: 'Ejercicio 1', pagina: 1, paso: 3, lectura: 'LEGIBLE', latex: 'f(g(x))=\\frac{2x^2+6x+5}{(x+2)(x+1)}' },
      { ejercicio: 'Ejercicio 1', pagina: 1, paso: 4, lectura: 'LEGIBLE', latex: '[Dom = \\mathbb{R} - \\{-1, -2\\}]' },
      { ejercicio: 'Ejercicio 5\\text{)}', pagina: 3, paso: 27, lectura: 'LEGIBLE', latex: 'a=-5' },
    ];
    const verdicts: ModelItemVerdict[] = [
      {
        ejercicioId: 'id-1',
        estado: 'CORRECTO',
        motivo: 'Tanto la composición como el dominio son equivalentes al resultado esperado.',
        resultadoLeido: '(f\\circ g)(x)=\\frac{2x^2+6x+5}{(x+2)(x+1)}, Dom=\\mathbb{R}-\\{-1,-2\\}',
        evidencia: { pagina: 1, paso: 4, ejercicio: 'Ejercicio 1' },
      },
      {
        ejercicioId: 'id-5',
        estado: 'CORRECTO',
        motivo: 'Obtuvo ambos parámetros correctamente.',
        resultadoLeido: 'a=-5, b=-16',
        evidencia: { pagina: 3, paso: 27, ejercicio: 'Ejercicio 5\\text{)}' },
      },
    ];
    const result = assessBookletResults({
      ...baseInput,
      maximum: 8,
      reference,
      transcription,
      verdicts,
    });
    expect(result.total).toBe(8);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'CORRECTO',
      puntos: 3.5,
      resultadoLeido: '(f\\circ g)(x)=\\frac{2x^2+6x+5}{(x+2)(x+1)}, Dom=\\mathbb{R}-\\{-1,-2\\}',
    });
    expect(result.assessment.items[1]).toMatchObject({
      estado: 'CORRECTO',
      puntos: 4.5,
      resultadoLeido: 'a=-5, b=-16',
    });
  });

  it('does not ignore a later doubtful reading for the same item', () => {
    const doubtful: TranscribedStep = { ...answer, pagina: 2, lectura: 'DUDOSA', latex: null };
    expect(score([answer, doubtful]).assessment.items[0])
      .toMatchObject({ estado: 'PENDIENTE', evidencia: { pagina: 2, paso: 1 } });
    expect(score([answer, { ...doubtful, ejercicio: '3b' }]).total).toBe(2);
  });

  it('blocks automatic maximum score when a later unidentified continuation or F08-linked step is DUDOSA, or when a later explicit RESPUESTA closing step exists', () => {
    const twoItemRef = [
      entry('1', { resultadoEsperado: 'x=5', puntajeMaximo: 5 }),
      entry('2', { resultadoEsperado: 'y=7', puntajeMaximo: 5 }),
    ];

    const withUnidentifiedDoubtfulClosing = assessBookletResults({
      ...baseInput,
      maximum: 10,
      reference: twoItemRef,
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=5' },
        {
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 1,
          lectura: 'DUDOSA',
          latex: null,
          marcaCierre: 'RESPUESTA',
        },
        { ejercicio: '2', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'y=7' },
      ],
      verdicts: [
        {
          ejercicioId: 'id-1',
          estado: 'CORRECTO',
          motivo: 'Paso 1 coincide.',
          resultadoLeido: 'x=5',
          evidencia: { ejercicio: '1', pagina: 1, paso: 1 },
        },
        {
          ejercicioId: 'id-2',
          estado: 'CORRECTO',
          motivo: 'Correcto.',
          resultadoLeido: 'y=7',
          evidencia: { ejercicio: '2', pagina: 1, paso: 1 },
        },
      ],
    });
    expect(withUnidentifiedDoubtfulClosing.total).toBeNull();
    expect(withUnidentifiedDoubtfulClosing.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE',
      puntos: null,
      evidencia: { ejercicio: 'Sin identificar', pagina: 1, paso: 1 },
    });

    const withF08LinkedDoubtfulStep = assessBookletResults({
      ...baseInput,
      maximum: 5,
      reference: [twoItemRef[0]!],
      transcription: [
        {
          pasoId: 's1',
          ejercicioId: 'id-1',
          ejercicio: '1',
          pagina: 1,
          paso: 1,
          lectura: 'LEGIBLE',
          latex: 'x=5',
        },
        {
          pasoId: 's2',
          ejercicioId: 'id-1',
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 1,
          lectura: 'DUDOSA',
          latex: null,
        },
      ],
      verdicts: [
        {
          ejercicioId: 'id-1',
          estado: 'CORRECTO',
          motivo: 'Correcto.',
          resultadoLeido: 'x=5',
          evidencia: { ejercicio: '1', pagina: 1, paso: 1 },
        },
      ],
    });
    expect(withF08LinkedDoubtfulStep.total).toBeNull();
    expect(withF08LinkedDoubtfulStep.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE',
      puntos: null,
    });

    const withLaterExplicitClosingAnswer = assessBookletResults({
      ...baseInput,
      maximum: 5,
      reference: [twoItemRef[0]!],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=5' },
        {
          ejercicio: '1',
          pagina: 1,
          paso: 2,
          lectura: 'LEGIBLE',
          latex: 'x=9',
          marcaCierre: 'RESPUESTA',
        },
      ],
      verdicts: [
        {
          ejercicioId: 'id-1',
          estado: 'CORRECTO',
          motivo: 'Citó borrador previo.',
          resultadoLeido: 'x=5',
          evidencia: { ejercicio: '1', pagina: 1, paso: 1 },
        },
      ],
    });
    expect(withLaterExplicitClosingAnswer.total).toBeNull();
    expect(withLaterExplicitClosingAnswer.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE',
      puntos: null,
      evidencia: { ejercicio: '1', pagina: 1, paso: 2 },
    });
  });

  it('uses the same exercise aliases and keeps result metadata in evidence only', () => {
    const result = score(
      [{ ...answer, ejercicio: 'a)' }],
      [{ ...verdict, resultadoLeido: 'x=1 (pagina 1, paso 1, ejercicio 3) a).',
        evidencia: { ejercicio: '3) a', pagina: 1, paso: 1 } }],
    );
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'CORRECTO', resultadoLeido: 'x=1', puntos: 2,
      evidencia: { ejercicio: 'a)', pagina: 1, paso: 1 },
    });
  });

  it('allows anchoring a scored sub-item to a legible unlabelled continuation or parent heading', () => {
    const continuationStep = { ...answer, ejercicio: 'Sin identificar', pagina: 2 };
    const parentStep = { ...answer, ejercicio: 'Ejercicio 3', pagina: 1 };
    expect(score([continuationStep], [{ ...verdict, evidencia: stepAnchor(continuationStep) }]).assessment.items[0])
      .toMatchObject({ estado: 'CORRECTO', puntos: 2, evidencia: stepAnchor(continuationStep) });
    expect(score([parentStep], [{ ...verdict, evidencia: stepAnchor(parentStep) }]).assessment.items[0])
      .toMatchObject({ estado: 'CORRECTO', puntos: 2, evidencia: stepAnchor(parentStep) });
  });

  it('requires all pages for unfinished work and scores incorrect legible answers with or without a box', () => {
    expect(score([answer], [{ ...verdict, estado: 'INCONCLUSO' }], false).total).toBeNull();
    expect(score([{ ...answer, marcaCierre: undefined }], [{ ...verdict, estado: 'INCORRECTO' }]).total).toBe(0);
    expect(score([answer], [{ ...verdict, estado: 'INCORRECTO' }], false).total).toBe(0);
  });

  it('distinguishes zero from pending for two exercises with the same page and step number', () => {
    const second = { ...answer, ejercicio: '3b', latex: 'x=2' };
    const input = {
      ...baseInput,
      maximum: 0.01,
      reference: [
        entry('3a', { resultadoEsperado: 'x=7', puntajeMaximo: 0.004 }),
        entry('3b', { resultadoEsperado: 'x=9', puntajeMaximo: 0.006 }),
      ],
      transcription: [answer, second],
      verdicts: [
        { ...verdict, estado: 'INCORRECTO' },
        { ...verdict, ejercicioId: 'id-3b', estado: 'INCONCLUSO', resultadoLeido: second.latex, evidencia: stepAnchor(second) },
      ] satisfies ModelItemVerdict[],
    };
    const complete = assessBookletResults({ ...input, completePages: true });
    expect(complete.total).toBe(0);
    expect(complete.assessment.items).toMatchObject([
      { estado: 'INCORRECTO', puntos: 0, evidencia: stepAnchor(answer) },
      { estado: 'INCONCLUSO', puntos: 0, evidencia: stepAnchor(second) },
    ]);
    expect(complete.assessment.subtotal).toEqual({ puntos: 0, puntajeMaximo: 0.01 });

    const incomplete = assessBookletResults({ ...input, completePages: false });
    expect(incomplete.total).toBeNull();
    expect(incomplete.assessment.items).toMatchObject([
      { estado: 'INCORRECTO', puntos: 0 },
      { estado: 'PENDIENTE', puntos: null },
    ]);
    expect(incomplete.assessment.subtotal).toEqual({ puntos: 0, puntajeMaximo: 0.004 });
  });

  it.each([[2, 6, 5, null], [2, 6, null, null], [0.1, 0.2, 0.3, 0.3], [0.004, 0.006, 0.01, 0.01]])(
    'emits a total only when the exact sum of %s and %s matches the explicit scale %s',
    (a, b, maximum, total) => {
      const next = { ...answer, ejercicio: '3b' };
      const nextVerdict = { ...verdict, ejercicioId: 'id-3b', evidencia: stepAnchor(next) };
      const result = assessBookletResults({
        ...baseInput, maximum,
        reference: [entry('3a', { ...criterion, puntajeMaximo: a! }), entry('3b', { ...criterion, puntajeMaximo: b! })],
        verdicts: [verdict, nextVerdict], transcription: [answer, next],
      });
      expect(result.total).toBe(total);
      expect(result.assessment.items.map((item) => item.puntos)).toEqual([a, b]);
    },
  );

  it('retains 499, 500, 501, and long accented LaTeX motivos intact without 500/600-character truncation', () => {
    const closingMarker = 'Conclusión verificada: sistema consistente con solución única.';
    const accentedLatexMotivo =
      'Planteaste con claridad la reducción de Gauss-Jordan y aplicaste la operación elemental $F_1 = F_1 + 2F_2$ conservando la fracción $\\frac{1}{2}$ sin pérdida de precisión aritmética en ninguna fila de la matriz aumentada. ' +
      'Además comprobaste explícitamente ambos valores $x = 4$ e $y = \\frac{1}{2}$ en las dos ecuaciones originales del sistema lineal antes de recuadrar la respuesta final, demostrando dominio del método autorizado en la asignatura. ' +
      'Mantén esa verificación algebraica paso a paso en futuros ejercicios con parámetros o matrices de mayor dimensión. ' +
      closingMarker;

    expect(Array.from(accentedLatexMotivo).length).toBeGreaterThan(600);

    for (const candidateMotivo of [
      `${'c'.repeat(485)} [CIERRE-499!]`,
      `${'c'.repeat(486)} [CIERRE-500!]`,
      `${'c'.repeat(487)} [CIERRE-501!]`,
      accentedLatexMotivo,
    ]) {
      const evaluated = score([answer], [{ ...verdict, motivo: candidateMotivo }]);
      expect(evaluated.assessment.items[0]?.motivo).toBe(candidateMotivo);
    }
    expect(Array.from(`${'c'.repeat(485)} [CIERRE-499!]`).length).toBe(499);
    expect(Array.from(`${'c'.repeat(486)} [CIERRE-500!]`).length).toBe(500);
    expect(Array.from(`${'c'.repeat(487)} [CIERRE-501!]`).length).toBe(501);
  });
});

function stepAnchor({ ejercicio, pagina, paso }: TranscribedStep) {
  return { ejercicio, pagina, paso };
}
