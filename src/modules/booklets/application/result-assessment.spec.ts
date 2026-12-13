import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type {
  ReferenceEntry,
  ResultCriterion,
} from '../../exams/application/types/exams.types.js';
import type { ModelItemVerdict } from './ports/booklet-pipeline.port.js';
import { assessBookletResults } from './result-assessment.js';
import type { TranscribedStep } from './types/booklets.types.js';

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
        resultadoLeido: 'I_2',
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
        resultadoLeido: 'n=1 => 1=1',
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
        evidencia: { pagina: 1, paso: 2 }, // DUDOSA step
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
        evidencia: { pagina: 1, paso: 1 },
      },
      {
        ejercicioId: 'id-3b',
        estado: 'CORRECTO',
        motivo: 'Equivalente.',
        resultadoLeido: '1/2',
        evidencia: { pagina: 1, paso: 2 },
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
});
