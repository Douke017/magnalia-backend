import type { ReferenceEntry, ResultCriterion } from '../../exams/application/types/exams.types.js';
import { readReferenceEntries } from '../../exams/application/reference-identity.js';
import { validatePage } from './pipeline-validation.js';
import { assessBookletResults } from './result-assessment.js';
import type { TranscribedStep } from './types/booklets.types.js';

const referenceId = '82e97ac5-d109-4490-9ec2-b5e008d95b2a';

function entry(key: string, criterion: ResultCriterion): ReferenceEntry {
  return {
    ejercicioId: key, ejercicio: key, claveEjercicio: key, clavePadre: null,
    pasos: [{ numero: 1, latex: criterion.resultadoEsperado }],
    criterioResultado: criterion,
  };
}

function step(exercise: string, number: number, latex: string, marked = false): TranscribedStep {
  return {
    ejercicio: exercise, pagina: 1, paso: number, latex, lectura: 'LEGIBLE',
    ...(marked ? { marcaCierre: 'RESPUESTA' } : {}),
  };
}

describe('Exact rational result assessment', () => {
  const shortcut = (reference: ReferenceEntry[], transcription: TranscribedStep[], maximum: number | null) =>
    assessBookletResults({ reference, transcription, referenceId, version: 1, maximum, completePages: true });

  it('checks a rational function and its domain as a single result', () => {
    const reference = [entry('1', { objetivo: { tipo: 'FUNCION_DOMINIO', expresion: 'f(x)', variable: 'x' },
      resultadoEsperado: String.raw`\frac{x+2}{x^2+3x+2};\mathbb{R}\setminus\{-1,-2\}`, puntajeMaximo: 2 })];
    const formula = step('1', 1, String.raw`f(x)=\frac{1}{x+1}`, true);
    const domain = step('1', 2, String.raw`[Dom=\mathbb{R}-\{-2,-1\}]`, true);
    expect(shortcut(reference, [formula, domain], 2).total).toBe(2);
    expect(shortcut(reference, [formula, { ...domain, latex: String.raw`Dom=\mathbb{R}-\{-1\}` }], 2).total).toBe(0);
    expect(shortcut(reference, [{ ...formula, latex: 'f(x)=1/x+1' }, domain], 2).total).toBeNull();
    expect(shortcut(reference, [formula], 2).total).toBeNull();
  });

  it('uses only a domain tied to the target variable or function', () => {
    const reference = [entry('1', { objetivo: { tipo: 'FUNCION_DOMINIO', expresion: 'f(x)', variable: 'x' },
      resultadoEsperado: 'x;R', puntajeMaximo: 2 })];
    const formula = step('1', 1, 'f(x)=x', true);
    for (const latex of ['y∈ℝ', 'Dom(g(x))=R']) {
      expect(shortcut(reference, [formula, step('1', 2, latex, true)], 2).assessment.items[0])
        .toMatchObject({ estado: 'PENDIENTE', puntos: null });
    }
    for (const latex of ['x∈ℝ', 'Dom(f(x))=R', 'Dom=R']) {
      expect(shortcut(reference, [formula, step('1', 2, latex, true), step('1', 3, 'y∈ℝ')], 2).total).toBe(2);
    }
    expect(shortcut(reference, [formula, step('1', 2, 'g(x)=x'), step('1', 3, 'Dom=R', true)], 2).total).toBeNull();
  });

  it.each(['1=g(x)', 'g(x)=1', 'g(x)=h(x)', '1=g(x)=h(x)'])(
    'cannot attach a bare domain for the preceding equality %s to another function', (latex) => {
      const reference = [entry('1', { objetivo: { tipo: 'FUNCION_DOMINIO', expresion: 'f(x)', variable: 'x' },
        resultadoEsperado: 'x;R', puntajeMaximo: 2 })];
      const steps = [step('1', 1, 'f(x)=x', true), step('1', 2, latex)];
      expect(shortcut(reference, [...steps, step('1', 3, 'Dom=R', true)], 2).assessment.items[0])
        .toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { paso: 3 } });
      expect(shortcut(reference, [...steps, step('1', 3, 'Dom(f(x))=R', true)], 2).total).toBe(2);
      expect(shortcut(reference, [step('1', 1, 'x=f(x)', true), step('1', 2, 'Dom=R', true)], 2).total).toBe(2);
    },
  );

  it.each(['x≠1', 'x\\neq 1', '1\\ne x'])(
    'anchors the later exclusion %s unless the declared domain already excludes the value', (latex) => {
      const target = { tipo: 'FUNCION_DOMINIO', expresion: 'f(x)', variable: 'x' } as const;
      const formula = step('1', 1, 'f(x)=x', true);
      const domain = step('1', 2, 'x∈R', true);
      const exclusion = { ...step('1', 3, latex), pagina: 2 };
      const allReals = [entry('1', { objetivo: target, resultadoEsperado: 'x;R', puntajeMaximo: 2 })];
      expect(shortcut(allReals, [formula, domain, exclusion], 2).assessment.items[0])
        .toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 2, paso: 3 } });
      expect(shortcut(allReals, [formula, domain, { ...exclusion, latex: 'y≠1' }], 2).total).toBe(2);

      const withoutOne = [entry('1', { objetivo: target, resultadoEsperado: 'x;R-{1}', puntajeMaximo: 2 })];
      const restricted = { ...domain, latex: 'x∈R-{1}' };
      expect(shortcut(withoutOne, [formula, restricted, exclusion], 2).total).toBe(2);
      expect(shortcut(withoutOne, [formula, restricted, { ...exclusion, latex: 'x≠1+1' }], 2).total).toBeNull();
    },
  );

  it.each(['f(x)≠x', 'f(x)\\neq x', 'f(x)\\ne x', 'x≠f(x)', 'x∉R'])(
    'anchors a possible correction for the same function or domain in %s', (latex) => {
      const reference = [entry('1', { objetivo: { tipo: 'FUNCION_DOMINIO', expresion: 'f(x)', variable: 'x' },
        resultadoEsperado: 'x;R', puntajeMaximo: 2 })];
      const answers = [step('1', 1, 'f(x)=x', true), step('1', 2, 'x∈R', true)];
      const correction = { ...step('1', 3, latex), pagina: 2 };
      expect(shortcut(reference, [...answers, correction], 2).assessment.items[0])
        .toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 2, paso: 3 } });
      expect(shortcut(reference, [...answers, { ...correction, latex: 'g(x)≠x' }], 2).total).toBe(2);
    },
  );

  it('checks assignments as one item and defers a possible later correction', () => {
    const reference = [entry('1', { objetivo: { tipo: 'ASIGNACIONES', nombres: ['p', 'q'] },
      resultadoEsperado: 'p=-3;q=1/2', puntajeMaximo: 2 })];
    const p = step('1', 1, 'p=-3', true);
    const q = step('1', 2, 'q=0.5', true);
    expect(shortcut(reference, [p, q], 2).total).toBe(2);
    expect(shortcut(reference, [p, { ...q, latex: 'q=2' }], 2).total).toBe(0);
    expect(shortcut(reference, [p], 2).total).toBeNull();
    expect(shortcut(reference, [p, q, step('1', 3, 'q≠0.5')], 2).assessment.items[0])
      .toMatchObject({ estado: 'PENDIENTE', evidencia: { paso: 3 } });
  });

  it('checks a verified exponential closing on the next page and defers an uncertain association', () => {
    const reference = [entry('1', { objetivo: { tipo: 'EXPONENCIAL' }, resultadoEsperado: 'e^{1/3}', puntajeMaximo: 2 })];
    const closing = { ...step('1', 2, String.raw`\exp(\frac{2}{6})`, true), pagina: 2 };
    expect(shortcut(reference, [step('1', 1, 'e'), closing], 2).assessment.items[0])
      .toMatchObject({ estado: 'CORRECTO', puntos: 2, evidencia: { pagina: 2, paso: 2 } });
    expect(shortcut(reference, [{ ...closing, ejercicio: 'Sin identificar' }], 2).total).toBeNull();
    expect(shortcut(reference, [{ ...closing, latex: 'e^{3/2}' }], 2).total).toBe(0);
    expect(shortcut(reference, [closing, step('1', 3, 'Fin')], 2).total).toBe(2);
    for (const latex of ['1', '\\sqrt{2}']) {
      const later = { ...step('1', 3, latex), pagina: 3 };
      expect(shortcut(reference, [closing, later], 2).assessment.items[0])
        .toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 3, paso: 3 } });
    }
  });

  it('requires a complete booklet and a legible boundary to confirm the proof is missing', () => {
    const reference = [entry('1', { objetivo: { tipo: 'DEMOSTRACION', valorEnunciado: '-3' },
      resultadoEsperado: 'Demostración por definición', puntajeMaximo: 2 })];
    const closing = { ...step('1', 1, String.raw`\lim_{x \to 1} (2x-5)=-3`), marcaCierre: 'LIMITE_VISIBLE' } as const;
    expect(shortcut(reference, [closing], 2).total).toBe(0);
    expect(shortcut(reference, [step('1', 1, String.raw`\delta=\varepsilon/2`), { ...closing, paso: 2 }], 2).total).toBeNull();
    expect(assessBookletResults({ reference, transcription: [closing], referenceId, version: 1,
      maximum: 2, completePages: false }).total).toBeNull();
  });

  it('defers a subitem omitted from the transcription even when all pages were received', () => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const reference = [entry('3a', criterion), entry('3b', criterion)];
    const answer = step('3a', 1, '[1]', true);
    const absent = shortcut(reference, [answer], 4);
    expect(absent.assessment.items).toMatchObject([
      { estado: 'CORRECTO', puntos: 2 },
      { estado: 'PENDIENTE', puntos: null, evidencia: null },
    ]);
    expect(absent.assessment.subtotal).toEqual({ puntos: 2, puntajeMaximo: 2 });
    expect(absent.total).toBeNull();
    const doubt = { ...step('Sin identificar', 1, '2', true), pagina: 2 };
    expect(shortcut(reference, [answer, doubt], 4).assessment.items[1])
      .toMatchObject({ estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 2, paso: 1 } });
  });

  it.each(['3 (b)', '3.b', 'Sin identificar'])('preserves a later correction under %s', (label) => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const otherCriterion = { ...criterion, objetivo: { tipo: 'VARIABLE', nombre: 'y' } as const };
    const parent = { ...entry('3', criterion), criterioResultado: null };
    const child = { ...entry('3b', criterion), clavePadre: '3' };
    const correction = { ...step(label, 2, 'x=2', label !== 'Sin identificar'), pagina: 2 };
    const result = shortcut([parent, child, entry('4', otherCriterion)], [
      step('3b', 1, 'x=1', true), correction, { ...step('4', 1, 'y=1', true), pagina: 2 },
    ], 4);
    expect(result.assessment.items).toMatchObject([
      { ejercicio: '3b', estado: 'PENDIENTE', puntos: null, resultadoLeido: 'x=2',
        evidencia: { pagina: 2, paso: 2, ejercicio: label } },
      { ejercicio: '4', estado: 'CORRECTO', puntos: 2 },
    ]);
    expect(result.assessment.subtotal).toEqual({ puntos: 2, puntajeMaximo: 2 });
    expect(result.total).toBeNull();
  });

  it('reads an existing reference label with the same key and original ID as a new label', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const legacy = { ...entry('3', criterion), ejercicio: 'Ejercicio 3 (b).', ejercicioId: 'saved-id' };
    const [reference] = readReferenceEntries(referenceId, JSON.stringify([legacy]));
    expect(reference).toMatchObject({ ejercicioId: 'saved-id', claveEjercicio: '3b', clavePadre: '3' });
    expect(shortcut([reference!], [step('3b', 1, 'x=1', true)], 2).total).toBe(2);
  });

  it('defers plausible subitems when the label is ambiguous and keeps independent points', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const subitems = ['3a', '3b', '3c'].map((key) => ({ ...entry(key, criterion), clavePadre: '3' }));
    const result = shortcut(subitems, [
      ...subitems.map(({ ejercicio }) => step(ejercicio, 1, 'x=1', true)),
      { ...step('3 (b/c)', 1, 'x=2', true), pagina: 2 },
    ], 6);
    expect(result.assessment.items).toMatchObject([
      { ejercicio: '3a', estado: 'CORRECTO', puntos: 2 },
      { ejercicio: '3b', estado: 'PENDIENTE', evidencia: { pagina: 2, paso: 1, ejercicio: '3 (b/c)' } },
      { ejercicio: '3c', estado: 'PENDIENTE', evidencia: { pagina: 2, paso: 1, ejercicio: '3 (b/c)' } },
    ]);
    expect(result.assessment.subtotal).toEqual({ puntos: 2, puntajeMaximo: 2 });
  });

  it('anchors a correction to a written response even if the reader omitted the mark', () => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const text = String.raw`\text{Respuesta final: 2}`;
    const result = shortcut([entry('1', criterion)], [
      step('1', 1, '1', true), { ...step('1', 2, text), pagina: 2 },
    ], 2);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, resultadoLeido: text, evidencia: { pagina: 2, paso: 2 },
    });
    expect(result.total).toBeNull();
  });

  it('keeps a possible correction to the same variable inside a text annotation', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const reference = [entry('1', criterion)];
    const answer = step('1', 1, 'x=1', true);
    const result = shortcut(reference, [answer, step('1', 2, '\\text{Respuesta final: x=2}')], 2);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 1, paso: 2 },
    });
    expect(shortcut(reference, [answer, step('1', 2, '\\text{Respuesta final: y=2}')], 2).total).toBe(2);
  });

  it('anchors a possible irrational result instead of emitting an unfinished zero', () => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const text = String.raw`\sqrt{2}`;
    const boundary = { ...step('1', 2, '2+'), marcaCierre: 'LIMITE_VISIBLE' } as const;
    const result = shortcut([entry('1', criterion)], [step('1', 1, text), boundary], 2);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, resultadoLeido: text, evidencia: { pagina: 1, paso: 1 },
    });
    expect(result.total).toBeNull();
    expect(shortcut([entry('1', criterion)], [step('1', 1, 'Fin'), boundary], 2).total).toBe(0);
  });

  it('keeps intermediate equalities and unsupported, conflicting or differently targeted answers pending', () => {
    const target: ResultCriterion['objetivo'] = { tipo: 'FUNCION', nombre: 'f', argumento: '3' };
    const criterion = { objetivo: target, resultadoEsperado: '-31', puntajeMaximo: 1 };
    const reference = ['1', '2', '3', '4', '5'].map((key) => entry(key, criterion));
    const result = shortcut(reference, [
      step('1', 1, 'f(3)=-31'),
      step('2', 1, 'f(-3)=-1', true),
      step('3', 1, 'f(3)=-31', true),
      step('3', 2, 'f(3)=-1', true),
      step('4', 1, 'f(3)=x+1', true),
      step('5', 1, 'f(3)=-3 1', true),
    ], 5);
    expect(result.assessment.items.map(({ estado }) => estado)).toEqual(Array(5).fill('PENDIENTE'));
    expect(result.assessment.subtotal).toBeNull();
    expect(result.total).toBeNull();
  });

  it('accepts another rational notation, distinguishes total zero, and adds the scale exactly', () => {
    const target: ResultCriterion['objetivo'] = { tipo: 'VALOR' };
    const reference = [
      entry('1', { objetivo: target, resultadoEsperado: '1/2', puntajeMaximo: 0.1 }),
      entry('2', { objetivo: target, resultadoEsperado: '2', puntajeMaximo: 0.2 }),
    ];
    const score = shortcut(reference, [step('1', 1, '\\boxed{0.5}', true), step('2', 1, '2', true)], 0.3);
    expect(score.total).toBe(0.3);
    const zero = shortcut(reference, [step('1', 1, '1', true), step('2', 1, '1', true)], 0.3);
    expect(zero.total).toBe(0);
    expect(zero.assessment.subtotal).toEqual({ puntos: 0, puntajeMaximo: 0.3 });
    const inconsistent = shortcut(reference, [step('1', 1, '1/2', true), step('2', 1, '2', true)], 1);
    expect(inconsistent.total).toBeNull();
    expect(inconsistent.assessment.subtotal).toEqual({ puntos: 0.3, puntajeMaximo: 0.3 });
  });

  it('verifies a result without allocating the global scale', () => {
    const reference = [entry('1', { objetivo: { tipo: 'VALOR' }, resultadoEsperado: '1/2', puntajeMaximo: null })];
    const result = shortcut(reference, [step('1', 1, '0.5', true)], 10);
    expect(result.assessment.items[0]).toMatchObject({ estado: 'CORRECTO', puntos: null });
    expect(result.assessment.subtotal).toBeNull();
    expect(result.total).toBeNull();
  });

  it.each([String.raw`x=\sqrt{2}`, 'x=2', String.raw`\sqrt{2}=x`])(
    'anchors a possible later correction at %s, even on the next page',
    (latex) => {
      const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
      const result = shortcut([entry('1', criterion)], [
        { ...step('1', 5, 'x=1', true) },
        { ...step('1', 6, latex), pagina: 2 },
      ], 2);
      expect(result.assessment.items[0]).toMatchObject({
        estado: 'PENDIENTE', puntos: null, resultadoLeido: latex, evidencia: { pagina: 2, paso: 6 },
      });
      expect(result.total).toBeNull();
    },
  );

  it('attributes an unlabeled doubtful continuation by reading order without changing other items', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const doubt: TranscribedStep = {
      ejercicio: 'Sin identificar', pagina: 2, paso: 1, latex: null, lectura: 'DUDOSA',
    };
    const result = shortcut([entry('1', criterion), entry('2', criterion)], [
      doubt,
      { ...step('2', 1, '1=x', true), pagina: 2 },
      step('1', 5, 'x=1', true),
    ], 4);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', evidencia: { pagina: 2, paso: 1, ejercicio: 'Sin identificar' },
    });
    expect(result.assessment.items[1]).toMatchObject({ estado: 'CORRECTO', puntos: 2 });
    expect(result.assessment.subtotal).toEqual({ puntos: 2, puntajeMaximo: 2 });
  });

  it('accepts reversed scalar targets and defers an equality with the target on both sides', () => {
    const variable = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const, resultadoEsperado: '1/2', puntajeMaximo: 2 };
    const functionValue = { objetivo: { tipo: 'FUNCION', nombre: 'f', argumento: '3' } as const,
      resultadoEsperado: '-31', puntajeMaximo: 2 };
    const result = shortcut([entry('1', variable), entry('2', functionValue), entry('3', variable)], [
      step('1', 1, '0.5=x', true),
      step('1', 2, String.raw`y=\sqrt{2}`),
      step('2', 1, '-31=f(1+2)', true),
      step('3', 1, 'x=x', true),
    ], 6);
    expect(result.assessment.items.map(({ estado, puntos }) => [estado, puntos]))
      .toEqual([['CORRECTO', 2], ['CORRECTO', 2], ['PENDIENTE', null]]);
  });

  it.each([
    { target: { tipo: 'VARIABLE', nombre: 'x' }, answer: 'x=1', later: 'x\\,=2' },
    { target: { tipo: 'VARIABLE', nombre: 'x' }, answer: 'x=1', later: 'x\\,=\\sqrt{2}' },
    { target: { tipo: 'VARIABLE', nombre: 'x' }, answer: 'x=1', later: '\\(2=\\left(x\\right)\\)' },
    { target: { tipo: 'FUNCION', nombre: 'f', argumento: '3' }, answer: 'f(3)=1', later: 'f(\\sqrt{9})=2' },
  ] as const)('defers a possible correction on the next page: $later', ({ target, answer, later }) => {
    const criterion = { objetivo: target, resultadoEsperado: '1', puntajeMaximo: 2 };
    const result = shortcut([entry('1', criterion)], [
      step('1', 1, answer, true),
      { ...step('1', 2, later), pagina: 2 },
    ], 2);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, resultadoLeido: later, evidencia: { pagina: 2, paso: 2 },
    });
    expect(result.total).toBeNull();
  });

  it('preserves a verified function result when the next argument is provably different', () => {
    const criterion = { objetivo: { tipo: 'FUNCION', nombre: 'f', argumento: '3' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const result = shortcut([entry('1', criterion)], [
      step('1', 1, 'f(3)=1', true),
      { ...step('1', 2, 'f(-3)=2', true), pagina: 2 },
    ], 2);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'CORRECTO', puntos: 2, evidencia: { pagina: 1, paso: 1 },
    });
    expect(result.total).toBe(2);
  });

  it('uses an unlabeled possible correction as evidence while keeping the numbered item as the unit of assessment', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const correction = { ...step('Sin identificar', 1, 'x=2', true), pagina: 2 };
    const result = shortcut([entry('1', criterion), entry('2', criterion)], [
      step('1', 1, 'x=1', true), correction, { ...step('2', 1, 'x=1', true), pagina: 2 },
    ], 4);
    expect(result.assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 2, paso: 1, ejercicio: 'Sin identificar' },
    });
    expect(result.assessment.items[1]).toMatchObject({ estado: 'CORRECTO', puntos: 2 });
    expect(shortcut([entry('1', criterion)], [step('1', 1, 'y=2'), correction], 2).total).toBeNull();
  });

  it('keeps an unmarked comment out of a verified scalar result and defers an unsupported marked result', () => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const answer = step('1', 1, '1', true);
    const reference = [entry('1', criterion)];
    const comment = { ...step('1', 2, '\\text{Fin}'), pagina: 2 };
    expect(shortcut(reference, [answer, comment], 2).total).toBe(2);
    expect(shortcut(reference, [answer, { ...comment, latex: '\\sqrt{2}', marcaCierre: 'RESPUESTA' }], 2)
      .assessment.items[0]).toMatchObject({
      estado: 'PENDIENTE', puntos: null, evidencia: { pagina: 2, paso: 2 },
    });
  });

  it.each(['x≠1', 'x\\neq 1', '1\\ne x', 'x\\neq 2/2'])(
    'anchors a contradiction from a validated page: %s',
    (latex) => {
      const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
        resultadoEsperado: '1', puntajeMaximo: 2 };
      const page = validatePage({ model: 'controlled', steps: [{ ejercicio: '1', latex, lectura: 'LEGIBLE' }] });
      const result = shortcut([entry('1', criterion)], [
        step('1', 1, 'x=1', true),
        ...page.steps.map((line) => ({ ...line, pagina: 2, paso: 2 })),
      ], 2);
      expect(result.assessment.items[0]).toMatchObject({
        estado: 'PENDIENTE', puntos: null, resultadoLeido: latex, evidencia: { pagina: 2, paso: 2 },
      });
      expect(result.total).toBeNull();
    },
  );

  it.each(['y\\neq 1', 'x\\neq 2'])('preserves a verified result given a compatible exclusion: %s', (latex) => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const,
      resultadoEsperado: '1', puntajeMaximo: 2 };
    const result = shortcut([entry('1', criterion)], [
      step('1', 1, 'x=1', true), { ...step('1', 2, latex), pagina: 2 },
    ], 2);
    expect(result.assessment.items[0]).toMatchObject({ estado: 'CORRECTO', evidencia: { pagina: 1, paso: 1 } });
    expect(result.total).toBe(2);
  });

  it.each(['Fin', '\\text{Fin}'])('recognizes a validated closing comment: %s', (latex) => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '1', puntajeMaximo: 2 };
    const page = validatePage({ model: 'controlled', steps: [{ ejercicio: '1', latex, lectura: 'LEGIBLE' }] });
    const comment = { ...page.steps[0]!, pagina: 2, paso: 2 };
    const reference = [entry('1', criterion)];
    const answer = step('1', 1, '1', true);
    expect(shortcut(reference, [answer, comment], 2).total).toBe(2);
    expect(shortcut(reference, [answer, { ...comment, marcaCierre: 'RESPUESTA' }], 2).total).toBeNull();
    expect(shortcut(reference, [answer, { ...comment, latex: 'pi' }], 2).total).toBeNull();
  });

  it('uses a visible boundary to anchor unfinished work when all sheets are confirmed', () => {
    const criterion = { objetivo: { tipo: 'VARIABLE', nombre: 'x' } as const, resultadoEsperado: '3', puntajeMaximo: 2 };
    const line = step('1', 1, '2x=6');
    const boundary = { ...line, marcaCierre: 'LIMITE_VISIBLE' } as const;
    expect(shortcut([entry('1', criterion)], [line], 2).total).toBeNull();
    const ended = shortcut([entry('1', criterion)], [boundary], 2);
    expect(ended.total).toBe(0);
    expect(ended.assessment.items[0]).toMatchObject({
      estado: 'INCONCLUSO', puntos: 0, evidencia: { pagina: 1, paso: 1 },
    });
    expect(assessBookletResults({
      reference: [entry('1', criterion)], transcription: [boundary], referenceId, version: 1,
      maximum: 2, completePages: false,
    }).total).toBeNull();
    expect(shortcut([entry('1', criterion)], [{ ...boundary, latex: 'x=3' }], 2).total).toBeNull();
  });

  it.each([true, false])('keeps a reference parent outside both subtotal and total (legacy criterion: %s)', (hasCriterion) => {
    const criterion = { objetivo: { tipo: 'VALOR' } as const, resultadoEsperado: '2', puntajeMaximo: 2 };
    const parent = { ...entry('3', criterion), criterioResultado: hasCriterion ? criterion : null };
    const child = { ...entry('3a', criterion), clavePadre: '3' };
    const result = shortcut([parent, child], [step('3', 1, '2', true), step('3a', 1, '2', true)], 2);
    expect(result.assessment.items.map(({ ejercicio }) => ejercicio)).toEqual(['3a']);
    expect(result.assessment.subtotal).toEqual({ puntos: 2, puntajeMaximo: 2 });
    expect(result.total).toBe(2);
  });
});
