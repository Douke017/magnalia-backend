import { latexToRichTypst, latexToTypst } from './latex-to-typst.js';

describe('Formula conversion for Typst', () => {
  it('converts fractions, both script forms, symbols, and Spanish text', () => {
    const input = String.raw`$\frac{x_i^{2}}{\alpha}^{\text{aproximación}} \leq \sqrt y$`;
    const x = { kind: 'symbol', value: 'x' };
    const i = { kind: 'symbol', value: 'i' };
    const two = { kind: 'symbol', value: '2' };
    const alpha = { kind: 'symbol', value: 'α' };
    expect(latexToTypst(input)).toEqual({
      kind: 'math',
      items: [
        {
          kind: 'scripts',
          base: {
            kind: 'fraction',
            numerator: [{ kind: 'scripts', base: x, sub: [i], sup: [two] }],
            denominator: [alpha],
          },
          sup: [{ kind: 'text', value: 'aproximación' }],
        },
        { kind: 'symbol', value: '≤' },
        { kind: 'root', value: [{ kind: 'symbol', value: 'y' }] },
      ],
    });
  });

  it('preserves matrix rows, columns, and delimiters', () => {
    expect(
      latexToTypst(String.raw`\[\begin{bmatrix}1&2\\3&4\end{bmatrix}\]`),
    ).toEqual({
      kind: 'math',
      items: [
        {
          kind: 'matrix',
          delimiter: '[',
          rows: [
            [
              [{ kind: 'symbol', value: '1' }],
              [{ kind: 'symbol', value: '2' }],
            ],
            [
              [{ kind: 'symbol', value: '3' }],
              [{ kind: 'symbol', value: '4' }],
            ],
          ],
        },
      ],
    });
  });

  it('preserves integral evaluation with an invisible left delimiter', () => {
    expect(
      latexToTypst(String.raw`\left.\frac{x^3}{3}\right|_0^1`),
    ).toMatchObject({
      kind: 'math',
      items: [
        {
          kind: 'scripts',
          base: {
            kind: 'delimited',
            value: [{ kind: 'fraction' }, { kind: 'symbol', value: '|' }],
          },
        },
      ],
    });
  });

  it('supports limits, trig operators, blackboard sets, nth roots, cases, and mixed prose with math', () => {
    expect(
      latexToTypst(String.raw`\lim_{x \to 0} \frac{\sin x}{x} = 1`),
    ).toMatchObject({ kind: 'math' });
    expect(
      latexToTypst(String.raw`x \in \mathbb{R} \setminus \{-2\}, \sqrt[3]{x}`),
    ).toMatchObject({ kind: 'math' });
    expect(
      latexToTypst(String.raw`f(x) = \begin{cases} x^2 & x \geq 0 \\ -x & x < 0 \end{cases}`),
    ).toMatchObject({ kind: 'math' });
    expect(
      latexToRichTypst(String.raw`El dominio es $x \in \mathbb{R} \setminus \{-2\}$ y $\lim_{x\to 2} f(x) = \frac{1}{4}$.`),
    ).toEqual({
      kind: 'rich',
      segments: [
        { kind: 'prose', value: 'El dominio es ' },
        expect.objectContaining({ kind: 'math' }),
        { kind: 'prose', value: ' y ' },
        expect.objectContaining({ kind: 'math' }),
        { kind: 'prose', value: '.' },
      ],
    });
    expect(
      latexToRichTypst('La función compuesta coincide con el resultado esperado.', 'prose'),
    ).toEqual({
      kind: 'literal',
      value: 'La función compuesta coincide con el resultado esperado.',
    });
  });

  it.each([
    '#read("fuera.txt")',
    String.raw`\frac{1}`,
    String.raw`\begin{pmatrix}1&2\\3\end{pmatrix}`,
    '{'.repeat(33) + 'x' + '}'.repeat(33),
  ])(
    'conserva como literal una expresión fuera del subconjunto (%s)',
    (value) => {
      expect(latexToTypst(value)).toEqual({ kind: 'literal', value: value });
    },
  );
});
