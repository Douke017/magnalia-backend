import { ArithmeticComparator } from './arithmetic-comparator.js';
import type { TranscribedStep } from './types/booklets.types.js';

const transcription = (latex: string, step: number): TranscribedStep => ({
  ejercicio: '1',
  pagina: 2,
  paso: step,
  latex,
  lectura: 'LEGIBLE',
});

describe('Booklet arithmetic comparison', () => {
  it('accepts exact equivalences and establishes a false equality without evaluating arbitrary text', async () => {
    const comparator = new ArithmeticComparator();
    const result = await comparator.compare({
      reference: [
        {
          ejercicio: 'Ejercicio 1',
          pasos: [
            { numero: 1, latex: 'x+1 = y' },
            { numero: 2, latex: '0.5 = 0.25 + 0.25' },
            { numero: 3, latex: '0.3 = 0.1 + 0.2' },
          ],
        },
      ],
      transcription: [
        transcription(' y = 1+x ', 1),
        transcription(String.raw`\frac{1}{2} = \frac{2}{4}`, 2),
        transcription('0.2+0.1 = 0.3', 3),
        transcription('3 / 2 = 1', 4),
        transcription('1 / 0 = 2', 5),
        transcription('x = y + z', 6),
      ],
      maximumScore: 100,
    });

    expect(result.estimatedScore).toBeNull();
    expect(
      result.observations.map(({ pagina: page, paso: step, categoria: category }) => [
        page,
        step,
        category,
      ]),
    ).toEqual([
      [2, 4, 'ERROR_SUSTENTADO'],
      [2, 5, 'PROCEDIMIENTO_POR_REVISAR'],
      [2, 6, 'PROCEDIMIENTO_POR_REVISAR'],
    ]);
  });
});

describe('Exercise-to-reference matching', () => {
  it('distinguishes 5, 5a, 5.1, and 5.2 with descriptive titles', async () => {
    const cases = [
      { ejercicio: '5', label: '5. Continuidad', valor: 10 },
      { ejercicio: '5a', label: 'Inciso 5a. Desarrollo', valor: 20 },
      { ejercicio: '5.1', label: 'Ejercicio 5.1: Desarrollo', valor: 30 },
      { ejercicio: '5.2', label: 'Problema 5.2. Desarrollo', valor: 40 },
    ];
    const result = await new ArithmeticComparator().compare({
      reference: cases.map(({ label, valor: value }) => ({
        ejercicio: label,
        pasos: [{ numero: 1, latex: `${value}=${value}` }],
      })),
      transcription: cases.map(({ ejercicio: exercise, valor: value }, index) => ({
        ...transcription(`${value}=${value - 1}+1`, index + 1),
        ejercicio: exercise,
      })),
      maximumScore: 20,
    });

    expect(result.observations).toEqual([]);
    expect(result.estimatedScore).toBeNull();
  });

  it('distinguishes method review, a missing reference, and an ambiguous match', async () => {
    const result = await new ArithmeticComparator().compare({
      reference: [
        { ejercicio: 'Ejercicio 1', pasos: [{ numero: 1, latex: 'y=x+1' }] },
        { ejercicio: 'Inciso 4: A', pasos: [{ numero: 1, latex: '4=4' }] },
        { ejercicio: 'Problema 4: B', pasos: [{ numero: 1, latex: '5=5' }] },
      ],
      transcription: [
        transcription('x=y-1', 1),
        { ...transcription('2=2', 2), ejercicio: '2' },
        { ...transcription('4=4', 3), ejercicio: '4' },
        { ...transcription('3=4', 4), latex: null, lectura: 'DUDOSA' },
      ],
      maximumScore: 20,
    });

    expect(result.observations).toEqual([
      expect.objectContaining({
        paso: 1,
        categoria: 'PROCEDIMIENTO_POR_REVISAR',
        detalle: expect.stringContaining('contrastar el método'),
      }),
      expect.objectContaining({
        paso: 2,
        categoria: 'PROCEDIMIENTO_POR_REVISAR',
        detalle: expect.stringContaining('se pueda asociar'),
      }),
      expect.objectContaining({
        paso: 3,
        categoria: 'PROCEDIMIENTO_POR_REVISAR',
        detalle: expect.stringContaining('más de un ejercicio'),
      }),
    ]);
    expect(result.estimatedScore).toBeNull();
  });
});
