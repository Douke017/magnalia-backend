import { latexToReportContent } from './report-math.js';

it.each([
  '\\frac{1}{2}$',
  'e^{2/3}$$',
  '\\(e^{2/3}',
  'e^{2/3}\\)',
  '\\left\\{ x\\neq -2\\,\\middle|\\,\\frac{x+1}{x+2} \\neq 0 \\right\\}=\\mathbb{R}\\setminus\\{-2,-1\\}',
  '\\forall \\varepsilon > 0, \\exists \\delta = \\frac{\\varepsilon}{3} \\text{ tal que } |(7-3x)-(-2)| < \\varepsilon',
])('renders repaired report math %s', (source) => {
  expect(latexToReportContent(source).kind).toBe('math');
});

it('preserves array alignment, vertical rules, full rules, and partial rules', () => {
  expect(latexToReportContent(
    '\\begin{array}{l|r}3x^2+x-1 & x+1 \\\\ \\cline{2-2} x^2 & 2 \\\\ \\hline 0 & 1 \\end{array}',
  )).toMatchObject({
    kind: 'math',
    items: [{
      kind: 'matrix',
      arrayLayout: {
        columns: ['l', 'r'], vertical: [1],
        horizontal: [{ y: 1, start: 1, end: 2 }, { y: 2, start: 0, end: 2 }],
      },
    }],
  });
});

it('typesets a plain Greek equation inside prose and replaces unsupported math with a notice', () => {
  expect(latexToReportContent('Elige delta = varepsilon/3 y justifica $\\desconocido{x}$.'))
    .toMatchObject({
      kind: 'rich',
      segments: [
        { kind: 'prose', value: 'Elige ' },
        { kind: 'math', items: expect.arrayContaining([{ kind: 'symbol', value: 'δ' }]) },
        { kind: 'prose', value: ' y justifica ' },
        { kind: 'prose', value: '[Fórmula pendiente de representación]' },
        { kind: 'prose', value: '.' },
      ],
    });
});

it('decodes Spanish accents in mixed prose without dropping the adjacent equation', () => {
  expect(latexToReportContent(String.raw`Composici\'{o}n en $x^2$ y se\~nal ping\"uino`))
    .toMatchObject({
      kind: 'rich',
      segments: [{ value: 'Composición en ' }, { kind: 'math' }, { value: ' y señal pingüino' }],
    });
});

it('preserves consecutive Spanish umlauts in a sentence', () => {
  expect(latexToReportContent(String.raw`\text{ping\"uino y cig\"ueña}`))
    .toEqual({ kind: 'literal', value: 'pingüino y cigüeña' });
});

it('renders quoted variable names, smart TeX quotes, umlaut accent typos, cancellations, and row arrows without placeholders', () => {
  for (const expression of [
    String.raw`\text{El valor de } "a" \text{ para que sea continua es } [a = -5]`,
    String.raw`\text{El valor d\"b\" para que sea continua es } [b = -16]`,
    '\\text{El valor de ``a\'\' para que sea continua es } [a = -5]',
    String.raw`\frac{0}{0}~\text{indeterminaci\"on}`,
    String.raw`\frac{\cancel{x}(2)}{(x)(\sqrt{1+x}+\sqrt{1-x})} \xrightarrow{F_2 - 2F_1} \overset{\text{Ind.}}{=} 1`,
  ]) {
    const rendered = JSON.stringify(latexToReportContent(expression));
    expect(rendered).not.toContain('Fórmula pendiente');
  }
});

it('renders manuscript layout without printing phantom terms or losing text', () => {
  const source = '\\begin{array}{l|r}x & y \\\\ \\cline{2-2}\\phantom{-7x^2}z & \\downarrow\\end{array}';
  const body = JSON.stringify(latexToReportContent(source));
  expect(body).toContain('↓');
  expect(body).toContain('horizontal');
  expect(body).not.toMatch(/phantom|7|pendiente/u);
  const prose = latexToReportContent("\\text{\\textquestiondown Cu\\'{a}l funci\\u00f3n? } x");
  expect(JSON.stringify(prose)).toContain('¿Cuál función?');
});

it('preserves the circled dot in report math', () => {
  expect(JSON.stringify(latexToReportContent('\\odot \\Rightarrow y'))).toContain('⊙');
});

it.each([
  '3-\\ \\boxed{\\frac{7}{2} = \\frac{7}{2}} \\checkmark Existe, cumple',
  '1-\\ f(-3) = -3a + b \\quad \\checkmark Existe',
])('preserves a handwritten check mark in %s', (source) => {
  const content = latexToReportContent(source);
  expect(JSON.stringify(content)).toContain('✓');
  expect(JSON.stringify(content)).not.toContain('pendiente de representación');
});
