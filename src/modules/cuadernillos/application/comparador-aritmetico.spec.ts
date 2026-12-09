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
