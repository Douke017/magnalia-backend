import type { ApiPropertyOptions } from '@nestjs/swagger';
export { parseResultCriterion } from '../../application/result-criterion-parser.js';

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
