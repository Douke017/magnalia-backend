import {
  definedOnDomain, equalDomain, equalFunction, parseAssignment, parseDomain,
  parseExponential, parseRationalFunction, stripAnswerFormatting,
} from '../../../common/validation/exact-result-expression.js';
import { equal, normalize, parseExactScalar, type Rational } from '../../../common/validation/exact-rational.js';
import type { ExtendedResultTarget } from '../../exams/application/types/exams.types.js';
import type { TranscribedStep } from './types/booklets.types.js';

type Reading = { step: TranscribedStep; confirmed: boolean };
type Verdict = {
  status: 'CORRECTO' | 'INCORRECTO' | 'INCONCLUSO' | 'PENDIENTE';
  step?: TranscribedStep;
  text?: string;
  reason?: string;
};

type Parser<T> = (source: string) => T | undefined;

function checkComponent<T>(
  rows: readonly Reading[], parse: Parser<T>, same: (a: T, b: T) => boolean,
  matches: (source: string, step: TranscribedStep) => boolean, allowUnknownMarked = false,
): { value: T; step: TranscribedStep } | { obstruction?: TranscribedStep } {
  const candidates = rows.filter(({ step }) => step.latex !== null &&
    (matches(stripAnswerFormatting(step.latex), step) || (allowUnknownMarked && step.marcaCierre === 'RESPUESTA')));
  const lastAnswer = candidates.findLast(({ step, confirmed }) => confirmed && step.marcaCierre === 'RESPUESTA');
  if (!lastAnswer) return { obstruction: candidates.at(-1)?.step };
  const value = parse(lastAnswer.step.latex!);
  if (value === undefined) return { obstruction: lastAnswer.step };
  const answerIndex = rows.indexOf(lastAnswer);
  const conflicting = candidates.find(({ step, confirmed }) => {
    if (step === lastAnswer.step) return false;
    const index = rows.findIndex((row) => row.step === step);
    if (index < answerIndex && step.marcaCierre !== 'RESPUESTA') return false;
    const other = parse(step.latex!);
    return other === undefined || !same(value, other) || (!confirmed && step.marcaCierre === 'RESPUESTA');
  });
  return conflicting ? { obstruction: conflicting.step } : { value, step: lastAnswer.step };
}

const pending = (step?: TranscribedStep): Verdict => ({
  status: 'PENDIENTE', step, reason: 'Falta una respuesta verificable para alguna parte del objetivo o hay evidencia contradictoria.',
});

function result(correct: boolean, steps: readonly TranscribedStep[], ordered: readonly Reading[]): Verdict {
  const last = ordered.findLast(({ step }) => steps.includes(step))?.step;
  return { status: correct ? 'CORRECTO' : 'INCORRECTO', step: last, text: steps.map((step) => step.latex).join(' ; ') };
}

const answerPrefix = /^(?:\\text\{)?(?:respuesta|resultado)(?:\s+final)?\s*[:=]/iu;
const relation = /(\\not\s*=|=|≠|∈|∉|≈|≃|≤|≥|<|>|\\(?:neq?|in|notin|approx|simeq|sim|leq?|geq?)\b)/u;
const scalarExclusion = /^(?:≠|\\neq?|\\not\s*=)$/u;

function relationParts(source: string): string[] {
  return stripAnswerFormatting(source).split(relation);
}

function functionOperands(parts: readonly string[]): string[] {
  return parts.flatMap((part, index) => {
    if (index % 2 !== 0) return [];
    const operand = normalize(part);
    return /^[a-zA-Z][a-zA-Z0-9]*\(.+\)$/u.test(operand) ? [operand] : [];
  });
}

function canRestrictDomain(source: string, variable: string, domain: readonly Rational[]): boolean {
  const parts = relationParts(source);
  const operator = parts.findIndex((part, index) => index % 2 === 1 && scalarExclusion.test(part) &&
    (normalize(parts[index - 1]!) === variable || normalize(parts[index + 1]!) === variable));
  if (operator < 0) return false;
  if (parts.length !== 3) return true;
  const other = normalize(parts[0]!) === variable ? parts[2]! : parts[0]!;
  // A statement with a named function on the left is about that function.
  // The formula check has already considered it if it names this target.
  if (normalize(parts[2]!) === variable && functionOperands([other]).length > 0) return false;
  const value = parseExactScalar(other);
  return value === undefined || !domain.some((excluded) => equal(excluded, value));
}

function functionWithDomain(target: Extract<ExtendedResultTarget, { tipo: 'FUNCION_DOMINIO' }>, expected: string, rows: readonly Reading[]): Verdict {
  const [formula, domain] = expected.split(';');
  const expectedFormula = formula && parseRationalFunction(formula, target.variable);
  const expectedDomain = domain && parseDomain(domain);
  if (!expectedFormula || !expectedDomain || !definedOnDomain(expectedFormula, expectedDomain)) return pending();
  const expression = normalize(target.expresion);
  const formulaMatches = (source: string) => {
    const parts = relationParts(source);
    return parts.length > 1 && functionOperands(parts).includes(expression);
  };
  const actualFormula = checkComponent(rows, (source) => {
    const [left, operator, right, ...rest] = relationParts(source);
    if (operator !== '=' || right === undefined || rest.length > 0) return;
    if (normalize(left!) === expression) return parseRationalFunction(right, target.variable);
    if (normalize(right) === expression) return parseRationalFunction(left!, target.variable);
  }, equalFunction, formulaMatches);

  if (!('value' in actualFormula)) return pending(actualFormula.obstruction);

  const contextualDomains = new Map<TranscribedStep, string | null>();
  let lastFunction: string | null = null;
  for (const { step, confirmed } of rows) {
    if (step.latex === null) continue;
    const parts = relationParts(step.latex);
    const functions = functionOperands(parts);
    if (parts.some((part, index) => index % 2 === 1 && part === '=') && functions.length > 0) {
      lastFunction = confirmed && functions.length === 1 ? functions[0]! : null;
    }
    if (/^(?:Dom(?:inio)?|\\operatorname\{Dom\})$/iu.test(normalize(parts[0]!))) {
      contextualDomains.set(step, lastFunction);
    }
  }
  const actualDomain = checkComponent(rows, (source) => {
    const [, operator, domain, ...rest] = relationParts(source);
    if (domain !== undefined && rest.length === 0 && /^(?:=|∈|\\in)$/u.test(operator!)) {
      return parseDomain(domain);
    }
  }, equalDomain, (source, step) => {
    const [left, operator] = relationParts(source);
    const identity = normalize(left!);
    if (operator === undefined) return false;
    if (identity === target.variable) return /^(?:∈|∉|\\(?:notin|in))$/u.test(operator);
    const qualified = /^(?:Dom(?:inio)?|\\operatorname\{Dom\})\((.+)\)$/iu.exec(identity);
    return qualified?.[1] === expression || contextualDomains.get(step) === expression;
  });
  if (!('value' in actualDomain)) {
    const lastBareDomain = rows.findLast(({ step }) => contextualDomains.has(step));
    return pending(actualDomain.obstruction ?? lastBareDomain?.step ?? actualFormula.step);
  }
  const domainIndex = rows.findIndex(({ step }) => step === actualDomain.step);
  const laterRestriction = rows.slice(domainIndex + 1).find(({ step }) => step.latex !== null &&
    (contextualDomains.get(step) === null || canRestrictDomain(step.latex, target.variable, actualDomain.value)));
  if (laterRestriction) return pending(laterRestriction.step);
  if (!definedOnDomain(actualFormula.value, actualDomain.value)) return pending(actualFormula.step);
  const possibleCorrection = rows.find(({ step }) => step.latex !== null && answerPrefix.test(stripAnswerFormatting(step.latex)));
  if (possibleCorrection) return pending(possibleCorrection.step);
  return result(equalFunction(expectedFormula, actualFormula.value) && equalDomain(expectedDomain, actualDomain.value),
    [actualFormula.step, actualDomain.step], rows);
}

function assignments(names: readonly string[], expected: string, rows: readonly Reading[]): Verdict {
  const expectedByName = new Map(expected.split(';').map(parseAssignment)
    .filter((value) => value !== undefined).map(({ name, value }) => [name, value]));
  const parts: TranscribedStep[] = [];
  let correct = true;
  for (const name of names) {
    const wanted = expectedByName.get(name);
    if (!wanted) return pending();
    const actual = checkComponent(rows, (source) => {
      const parsed = parseAssignment(source);
      if (parsed?.name === name) return parsed.value;
    }, equal, (source) => {
      const symbol = /^([a-zA-Z][a-zA-Z0-9]*)\s*(?:=|≠|≈|[<>≤≥]|\\(?:neq?|approx|leq?|geq?)\b)/u.exec(source);
      return symbol?.[1] === name || answerPrefix.test(source);
    });
    if (!('value' in actual)) return pending(actual.obstruction);
    correct &&= equal(wanted, actual.value);
    parts.push(actual.step);
  }
  return result(correct, parts, rows);
}

function demonstrablyIncomplete(rows: readonly Reading[], completePages: boolean, given: string): Verdict {
  const last = rows.at(-1)?.step;
  const givenValue = parseExactScalar(given);
  if (!last || !givenValue || !completePages || !rows.every(({ confirmed, step }) => confirmed && step.lectura === 'LEGIBLE')) {
    return pending(last);
  }
  if (last.marcaCierre !== 'LIMITE_VISIBLE') return pending(last);
  let restatement = false;
  for (const { step } of rows) {
    const source = stripAnswerFormatting(step.latex!);
    const end = source.split(/\\(?:long)?to\s*\\text\{/u)[0]!.trim();
    const equalSign = end.lastIndexOf('=');
    const rhs = parseExactScalar(equalSign < 0 ? end : end.slice(equalSign + 1));
    const numericLimit = /^\\lim_\{[a-zA-Z]\s*\\to\s*[+-]?\d+(?:\.\d+)?\}\s*[\d\s()+*/−-]+$/u.test(end.slice(0, equalSign).trim());
    const statedLimit = /^\\lim_\{([a-zA-Z])\s*\\to\s*[+-]?\d+(?:\.\d+)?\}\s*\(?\s*[\d\s+*/−-]*(?:\1)[\d\s+*/−-]*\)?$/u.test(end.slice(0, equalSign).trim());
    if (rhs && equal(rhs, givenValue) && (equalSign < 0 || numericLimit || statedLimit)) {
      restatement = true;
      continue;
    }
    const informal = /^\\text\{((?:un|el)\s+l[ií]mite[^:{};=]*)\}(?:\s*\[[a-zA-Z]\s*\\to\s*[+-]?\d+(?:\.\d+)?\])?$/iu.exec(source);
    if (informal && /\baproxima/iu.test(informal[1]!) &&
        !/\b(?:[eé]psilon|delta|para (?:cada|todo)|existe|distancia|desigualdad|menor|mayor)\b/iu.test(informal[1]!)) continue;
    return pending(step);
  }
  return restatement
    ? { status: 'INCONCLUSO', step: last, reason: 'El escrito solo reitera o calcula el valor del límite. Falta la demostración solicitada.' }
    : pending(last);
}

export function assessExtendedResult(
  target: ExtendedResultTarget, expected: string, rows: readonly Reading[], completePages: boolean,
): Verdict {
  if (target.tipo === 'DEMOSTRACION') return demonstrablyIncomplete(rows, completePages, target.valorEnunciado);
  const firstAnswer = rows.findIndex(({ step }) => step.marcaCierre === 'RESPUESTA');
  const doubt = rows.find(({ step }, index) => step.lectura === 'DUDOSA' &&
    (step.marcaCierre !== undefined || firstAnswer < 0 || index >= firstAnswer));
  if (doubt) return pending(doubt.step);
  if (target.tipo === 'FUNCION_DOMINIO') return functionWithDomain(target, expected, rows);
  if (target.tipo === 'ASIGNACIONES') return assignments(target.nombres, expected, rows);
  const wanted = parseExponential(expected);
  if (!wanted) return pending();
  const actual = checkComponent(rows, parseExponential, equal,
    (source) => parseExponential(source) !== undefined ||
      /^(?:=?\s*[+-−]?\s*(?:\d|e\b|\\(?:sqrt|[dt]?frac|mathrm)\b)|\\?(?:operatorname\{)?exp\b)/u.test(source) ||
      answerPrefix.test(source), true);
  return 'value' in actual ? result(equal(actual.value, wanted), [actual.step], rows) : pending(actual.obstruction);
}
