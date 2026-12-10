import { ComparadorAritmetico } from './comparador-aritmetico.js';
import type { PasoTranscrito } from './types/cuadernillos.types.js';

const transcripcion = (latex: string, paso: number): PasoTranscrito => ({
  ejercicio: '1',
  pagina: 2,
  paso,
  latex,
  lectura: 'LEGIBLE',
});

describe('Comparación aritmética de cuadernillos', () => {
  it('acepta equivalencias exactas y sustenta una igualdad falsa sin evaluar texto arbitrario', async () => {
    const comparador = new ComparadorAritmetico();
    const resultado = await comparador.comparar({
      referencia: [
        {
          ejercicio: 'Ejercicio 1',
          pasos: [
            { numero: 1, latex: 'x+1 = y' },
            { numero: 2, latex: '0.5 = 0.25 + 0.25' },
            { numero: 3, latex: '0.3 = 0.1 + 0.2' },
          ],
        },
      ],
      transcripcion: [
        transcripcion(' y = 1+x ', 1),
        transcripcion(String.raw`\frac{1}{2} = \frac{2}{4}`, 2),
        transcripcion('0.2+0.1 = 0.3', 3),
        transcripcion('3 / 2 = 1', 4),
        transcripcion('1 / 0 = 2', 5),
        transcripcion('x = y + z', 6),
      ],
      puntajeMaximo: 100,
    });

    expect(resultado.puntajeEstimado).toBeNull();
    expect(
      resultado.observaciones.map(({ pagina, paso, categoria }) => [
        pagina,
        paso,
        categoria,
      ]),
    ).toEqual([
      [2, 4, 'ERROR_SUSTENTADO'],
      [2, 5, 'PROCEDIMIENTO_POR_REVISAR'],
      [2, 6, 'PROCEDIMIENTO_POR_REVISAR'],
    ]);
  });
});

describe('Asociación del ejercicio con su referencia', () => {
  it('distingue 5, 5a, 5.1 y 5.2 con títulos descriptivos', async () => {
    const casos = [
      { ejercicio: '5', etiqueta: '5. Continuidad', valor: 10 },
      { ejercicio: '5a', etiqueta: 'Inciso 5a. Desarrollo', valor: 20 },
      { ejercicio: '5.1', etiqueta: 'Ejercicio 5.1: Desarrollo', valor: 30 },
      { ejercicio: '5.2', etiqueta: 'Problema 5.2. Desarrollo', valor: 40 },
    ];
    const resultado = await new ComparadorAritmetico().comparar({
      referencia: casos.map(({ etiqueta, valor }) => ({
        ejercicio: etiqueta,
        pasos: [{ numero: 1, latex: `${valor}=${valor}` }],
      })),
      transcripcion: casos.map(({ ejercicio, valor }, index) => ({
        ...transcripcion(`${valor}=${valor - 1}+1`, index + 1),
        ejercicio,
      })),
      puntajeMaximo: 20,
    });

    expect(resultado.observaciones).toEqual([]);
    expect(resultado.puntajeEstimado).toBeNull();
  });

  it('distingue un método por revisar, una referencia ausente y una asociación ambigua', async () => {
    const resultado = await new ComparadorAritmetico().comparar({
      referencia: [
        { ejercicio: 'Ejercicio 1', pasos: [{ numero: 1, latex: 'y=x+1' }] },
        { ejercicio: 'Inciso 4: A', pasos: [{ numero: 1, latex: '4=4' }] },
        { ejercicio: 'Problema 4: B', pasos: [{ numero: 1, latex: '5=5' }] },
      ],
      transcripcion: [
        transcripcion('x=y-1', 1),
        { ...transcripcion('2=2', 2), ejercicio: '2' },
        { ...transcripcion('4=4', 3), ejercicio: '4' },
        { ...transcripcion('3=4', 4), latex: null, lectura: 'DUDOSA' },
      ],
      puntajeMaximo: 20,
    });

    expect(resultado.observaciones).toEqual([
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
    expect(resultado.puntajeEstimado).toBeNull();
  });
});
