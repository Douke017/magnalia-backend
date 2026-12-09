import { latexToTypst } from './latex-to-typst.js';

describe('Conversión de fórmulas a datos para Typst', () => {
  it('convierte fracciones, ambas escrituras de scripts, símbolos y texto en español', () => {
    const entrada = String.raw`$\frac{x_i^{2}}{\alpha}^{\text{aproximación}} \leq \sqrt y$`;
    const x = { tipo: 'simbolo', valor: 'x' };
    const i = { tipo: 'simbolo', valor: 'i' };
    const dos = { tipo: 'simbolo', valor: '2' };
    const alfa = { tipo: 'simbolo', valor: 'α' };
    expect(latexToTypst(entrada)).toEqual({
      tipo: 'matematica',
      elementos: [
        {
          tipo: 'scripts',
          base: {
            tipo: 'fraccion',
            numerador: [{ tipo: 'scripts', base: x, sub: [i], sup: [dos] }],
            denominador: [alfa],
          },
          sup: [{ tipo: 'texto', valor: 'aproximación' }],
        },
        { tipo: 'simbolo', valor: '≤' },
        { tipo: 'raiz', valor: [{ tipo: 'simbolo', valor: 'y' }] },
      ],
    });
  });

  it('conserva filas y columnas de una matriz con delimitadores', () => {
    expect(
      latexToTypst(String.raw`\[\begin{bmatrix}1&2\\3&4\end{bmatrix}\]`),
    ).toEqual({
      tipo: 'matematica',
      elementos: [
        {
          tipo: 'matriz',
          delimitador: '[',
          filas: [
            [
              [{ tipo: 'simbolo', valor: '1' }],
              [{ tipo: 'simbolo', valor: '2' }],
            ],
            [
              [{ tipo: 'simbolo', valor: '3' }],
              [{ tipo: 'simbolo', valor: '4' }],
            ],
          ],
        },
      ],
    });
  });

  it('mantiene la evaluación de una integral con delimitador izquierdo invisible', () => {
    expect(
      latexToTypst(String.raw`\left.\frac{x^3}{3}\right|_0^1`),
    ).toMatchObject({
      tipo: 'matematica',
      elementos: [
        {
          tipo: 'scripts',
          base: {
            tipo: 'delimitado',
            valor: [{ tipo: 'fraccion' }, { tipo: 'simbolo', valor: '|' }],
          },
        },
      ],
    });
  });

  it.each([
    '#read("fuera.txt")',
    String.raw`\frac{1}`,
    String.raw`\begin{pmatrix}1&2\\3\end{pmatrix}`,
    '{'.repeat(33) + 'x' + '}'.repeat(33),
  ])(
    'conserva como literal una expresión fuera del subconjunto (%s)',
    (valor) => {
      expect(latexToTypst(valor)).toEqual({ tipo: 'literal', valor });
    },
  );
});
