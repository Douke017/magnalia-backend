import type { ApiPropertyOptions } from '@nestjs/swagger';
import { parseExactScalar } from '../../../../common/validation/exact-rational.js';
import {
  definedOnDomain, parseAssignment, parseDomain, parseExponential, parseRationalFunction,
} from '../../../../common/validation/exact-result-expression.js';
import type { ResultCriterion, ResultTarget } from '../../application/types/exams.types.js';

const resultTargetBranches: NonNullable<ApiPropertyOptions['oneOf']> = [
  {
    type: 'object', additionalProperties: false, required: ['tipo'],
    properties: { tipo: { type: 'string', enum: ['VALOR'] } },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo', 'nombre'],
    properties: {
      tipo: { type: 'string', enum: ['VARIABLE'] },
      nombre: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9]{0,15}$' },
    },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo', 'nombre', 'argumento'],
    properties: {
      tipo: { type: 'string', enum: ['FUNCION'] },
      nombre: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9]{0,15}$' },
      argumento: { type: 'string', maxLength: 128 },
    },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo'],
    properties: { tipo: { type: 'string', enum: ['EXPONENCIAL'] } },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo', 'expresion', 'variable'],
    properties: {
      tipo: { type: 'string', enum: ['FUNCION_DOMINIO'] },
      expresion: { type: 'string', pattern: '^(?:[a-zA-Z]+\\([a-zA-Z]\\)|[a-zA-Z]+\\([a-zA-Z]+\\([a-zA-Z]\\)\\))$', maxLength: 32 },
      variable: { type: 'string', pattern: '^[a-zA-Z]$' },
    },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo', 'nombres'],
    properties: {
      tipo: { type: 'string', enum: ['ASIGNACIONES'] },
      nombres: {
        type: 'array', minItems: 2, maxItems: 8, uniqueItems: true,
        items: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9]{0,15}$' },
      },
    },
  },
  {
    type: 'object', additionalProperties: false, required: ['tipo', 'valorEnunciado'],
    properties: {
      tipo: { type: 'string', enum: ['DEMOSTRACION'] },
      valorEnunciado: { type: 'string', maxLength: 128, description: 'Valor escalar racional dado en el enunciado.' },
    },
  },
];

export const resultCriterionSchema = {
  type: 'object',
  nullable: true,
  required: ['objetivo', 'resultadoEsperado', 'puntajeMaximo'],
  properties: {
    objetivo: {
      type: 'object',
      properties: {},
      oneOf: resultTargetBranches,
    },
    resultadoEsperado: {
      type: 'string', minLength: 1, maxLength: 128,
      description: 'Escalar racional, exponencial de base e con exponente racional, fórmula y dominio separados por punto y coma, asignaciones separadas por punto y coma, o indicación de la demostración esperada según el objetivo.',
    },
    puntajeMaximo: { type: 'number', nullable: true, minimum: 0, exclusiveMinimum: true, maximum: 1000 },
  },
} satisfies ApiPropertyOptions;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 &&
    parseExactScalar(value) !== undefined;
}

function parseTarget(value: unknown): ResultTarget | undefined {
  if (!isRecord(value)) return;
  const size = Object.keys(value).length;
  if (value.tipo === 'VALOR' && size === 1) return { tipo: 'VALOR' };
  if (value.tipo === 'EXPONENCIAL' && size === 1) return { tipo: 'EXPONENCIAL' };
  if (value.tipo === 'FUNCION_DOMINIO' && size === 3 && typeof value.expresion === 'string' &&
      value.expresion.length <= 32 && typeof value.variable === 'string' &&
      /^[a-zA-Z]$/u.test(value.variable)) {
    const expression = /^(?:[a-zA-Z]+\(([a-zA-Z])\)|[a-zA-Z]+\([a-zA-Z]+\(([a-zA-Z])\)\))$/u.exec(value.expresion);
    if ((expression?.[1] ?? expression?.[2]) === value.variable) {
      return { tipo: 'FUNCION_DOMINIO', expresion: value.expresion, variable: value.variable };
    }
  }
  if (value.tipo === 'ASIGNACIONES' && size === 2 && Array.isArray(value.nombres) &&
      value.nombres.length >= 2 && value.nombres.length <= 8 && new Set(value.nombres).size === value.nombres.length) {
    const names: unknown[] = value.nombres;
    if (names.every((name): name is string => typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9]{0,15}$/u.test(name))) {
      return { tipo: 'ASIGNACIONES', nombres: [...names].sort() };
    }
  }
  if (value.tipo === 'DEMOSTRACION' && size === 2 && isScalar(value.valorEnunciado)) {
    return { tipo: 'DEMOSTRACION', valorEnunciado: value.valorEnunciado.trim() };
  }
  if (typeof value.nombre !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]{0,15}$/u.test(value.nombre)) return;
  if (value.tipo === 'VARIABLE' && size === 2) return { tipo: 'VARIABLE', nombre: value.nombre };
  if (value.tipo === 'FUNCION' && size === 3 && isScalar(value.argumento)) {
    return { tipo: 'FUNCION', nombre: value.nombre, argumento: value.argumento.trim() };
  }
}

function validExpected(target: ResultTarget, expected: string): boolean {
  switch (target.tipo) {
    case 'EXPONENCIAL': return parseExponential(expected) !== undefined;
    case 'FUNCION_DOMINIO': {
      const parts = expected.split(';');
      if (parts.length !== 2) return false;
      const formula = parseRationalFunction(parts[0]!, target.variable);
      const domain = parseDomain(parts[1]!);
      return formula !== undefined && domain !== undefined && definedOnDomain(formula, domain);
    }
    case 'ASIGNACIONES': {
      const names = expected.split(';').map((part) => parseAssignment(part)?.name);
      return names.length === target.nombres.length && target.nombres.every((name) => names.includes(name));
    }
    case 'DEMOSTRACION': return expected.length > 0;
    default: return isScalar(expected);
  }
}

export function parseResultCriterion(value: unknown): ResultCriterion | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 3 || typeof value.resultadoEsperado !== 'string' ||
      value.resultadoEsperado.length > 128) return;
  const target = parseTarget(value.objetivo);
  const maximum = value.puntajeMaximo;
  if (!target || !validExpected(target, value.resultadoEsperado.trim()) || (maximum !== null &&
      (typeof maximum !== 'number' || !Number.isFinite(maximum) || maximum <= 0 || maximum > 1000))) return;
  return { objetivo: target, resultadoEsperado: value.resultadoEsperado.trim(), puntajeMaximo: maximum };
}
