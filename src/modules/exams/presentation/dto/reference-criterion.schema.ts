import type { ApiPropertyOptions } from '@nestjs/swagger';
export { parseResultCriterion } from '../../application/result-criterion-parser.js';

export const resultCriterionSchema = {
  type: 'object',
  nullable: true,
  additionalProperties: false,
  required: ['resultadoEsperado', 'puntajeMaximo'],
  properties: {
    resultadoEsperado: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description:
        'Resultado final esperado del ejercicio o subinciso en LaTeX o texto matemático (cualquier asignatura de ciencias exactas).',
    },
    puntajeMaximo: {
      type: 'number',
      nullable: true,
      minimum: 0,
      exclusiveMinimum: true,
      maximum: 1000,
      description:
        'Ponderación máxima asignada al ítem con hasta dos decimales al confirmar, o null si todavía no se ha definido.',
    },
  },
} satisfies ApiPropertyOptions;
