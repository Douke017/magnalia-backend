import { normalizeStoredResultCriterion, parseProposedResultCriterion, parseResultCriterion } from './result-criterion-parser.js';

it('keeps historical maximums intact and validates two decimals on new confirmations', () => {
  const historical = { resultadoEsperado: 'x=1', puntajeMaximo: 0.004 };
  expect(parseResultCriterion(historical)).toBeUndefined();
  expect(normalizeStoredResultCriterion({ ...historical, objetivo: { tipo: 'VALOR' } })).toEqual(historical);
  expect(parseProposedResultCriterion(historical)?.puntajeMaximo).toBeNull();
  const confirmed = { ...historical, puntajeMaximo: 0.01 };
  expect(normalizeStoredResultCriterion(parseResultCriterion(confirmed))).toEqual(confirmed);
});

it.each([
  ['\\frac{1}{2}$', '\\frac{1}{2}'],
  ['$$e^{2/3}', 'e^{2/3}'],
  ['x+2\\)', 'x+2'],
  ['\\(x+2', 'x+2'],
  ['\\(x+2\\)', '\\(x+2\\)'],
  ['Si $x>1$, entonces $$x^2>1$$', 'Si $x>1$, entonces $$x^2>1$$'],
])('only removes unmatched math delimiters when saving %s', (resultadoEsperado, saved) => {
  expect(parseResultCriterion({ resultadoEsperado, puntajeMaximo: 2 })?.resultadoEsperado).toBe(saved);
});
