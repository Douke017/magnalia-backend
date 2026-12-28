import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { HttpException } from '@nestjs/common';
import { isValidUuid } from '../../../../common/validation/uuid.js';
import { ReferenceStepDto } from './exams.dto.js';
import type { ResultCriterion } from '../../application/types/exams.types.js';
import { parseResultCriterion, resultCriterionSchema } from './reference-criterion.schema.js';

const MAX_STEPS = 100;
const MAX_TOTAL_CHARACTERS = 32_000;

@ApiSchema({ name: 'ConfirmacionReferencia' })
export class ReferenceConfirmationDto {
  @ApiProperty({ type: String, format: 'uuid' })
  ejercicioId: string;

  @ApiProperty({ type: String, format: 'uuid' })
  referenciaVersionBase: string;

  @ApiProperty({ type: [ReferenceStepDto], minItems: 1, maxItems: MAX_STEPS,
    description: 'Pasos consecutivos desde 1, en orden de envío, con hasta 32000 caracteres en total.' })
  pasos: ReferenceStepDto[];

  @ApiProperty({ ...resultCriterionSchema, selfRequired: false })
  criterioResultado?: ResultCriterion | null;
}

@ApiSchema({ name: 'ConflictoConfirmacionReferencia' })
export class ReferenceConfirmationConflictDto {
  @ApiProperty({ type: 'integer', enum: [409] })
  statusCode: number;

  @ApiProperty()
  message: string;

  @ApiProperty({ enum: ['REFERENCIA_VERSION_OBSOLETA', 'REFERENCIA_NO_DISPONIBLE', 'CLAVE_REUTILIZADA', 'CONFLICTO_ACADEMICO'] })
  codigo: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  referenciaVersion?: string;
}

@ApiSchema({ name: 'ErrorValidacionReferencia' })
export class ReferenceValidationErrorDto {
  @ApiProperty({ type: 'integer', enum: [400] })
  statusCode: number;

  @ApiProperty()
  message: string;

  @ApiProperty({ enum: ['SOLICITUD_INVALIDA'] })
  codigo: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1 })
  paso?: number;
}

function invalid(message: string, step?: number): never {
  throw new HttpException({
    statusCode: 400, codigo: 'SOLICITUD_INVALIDA', message,
    ...(step === undefined ? {} : { paso: step }),
  }, 400);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseReferenceConfirmation(value: unknown): ReferenceConfirmationDto {
  if (!isRecord(value) || Object.keys(value).some((key) =>
        !['ejercicioId', 'referenciaVersionBase', 'pasos', 'criterioResultado'].includes(key)) ||
      !isValidUuid(value.ejercicioId) || !isValidUuid(value.referenciaVersionBase) ||
      !Array.isArray(value.pasos) || value.pasos.length < 1 || value.pasos.length > MAX_STEPS) {
    return invalid('Envíe el ejercicio, la versión base y entre 1 y 100 pasos.');
  }

  let total = 0;
  const steps = (value.pasos as unknown[]).map((step, index) => {
    const number = index + 1;
    if (!isRecord(step) || Object.keys(step).length !== 2 || step.numero !== number ||
        typeof step.latex !== 'string' || !step.latex.trim()) {
      return invalid('Cada paso debe tener numeración consecutiva desde 1 y contenido LaTeX.', number);
    }
    const length = Array.from(step.latex).length;
    total += length;
    if (length > 9000 || total > MAX_TOTAL_CHARACTERS) {
      return invalid('El contenido supera el límite de caracteres permitido.', number);
    }
    return { numero: number, latex: step.latex };
  });
  const criterion = value.criterioResultado === null
    ? null : parseResultCriterion(value.criterioResultado);
  if ('criterioResultado' in value && criterion === undefined) {
    return invalid('El criterio requiere un resultado esperado no vacío y un máximo mayor a cero, de hasta 1000 y dos decimales, o nulo.');
  }
  return {
    ejercicioId: value.ejercicioId.toLowerCase(),
    referenciaVersionBase: value.referenciaVersionBase.toLowerCase(),
    pasos: steps,
    ...(criterion === undefined ? {} : { criterioResultado: criterion }),
  };
}
