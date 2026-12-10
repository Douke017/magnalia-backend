import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ROSTER_ROW_ERROR_CODES,
  type RosterRowErrorCode,
} from '../constants/app.constants.js';

export const API_ERROR_CODES = [
  'SESION_REQUERIDA',
  'SOLICITUD_INVALIDA',
  'RECURSO_NO_ENCONTRADO',
  'CONFLICTO_ACADEMICO',
  'CLAVE_REUTILIZADA',
  'ARCHIVO_GRANDE',
  'TIPO_ARCHIVO_INVALIDO',
  'NOMINA_INVALIDA',
  'INFORME_PENDIENTE',
  'REINTENTO_NO_DISPONIBLE',
  'DEPENDENCIA_NO_DISPONIBLE',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

@ApiSchema({ name: 'ErrorFilaNomina' })
export class RosterRowErrorDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    description:
      'Numero de fila fisica base 1 del archivo. Usa fila 1 para CABECERA_INVALIDA y NOMINA_VACIA.',
  })
  fila: number;

  @ApiProperty({
    enum: ROSTER_ROW_ERROR_CODES,
    description: 'Codigo estable del motivo de rechazo en esa fila.',
  })
  codigo: RosterRowErrorCode;
}

@ApiSchema({ name: 'ErrorFase1' })
export class CodedApiErrorDto {
  @ApiProperty({
    type: 'integer',
    minimum: 400,
    maximum: 599,
  })
  statusCode: number;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 240,
  })
  message: string;

  @ApiProperty({
    enum: API_ERROR_CODES,
  })
  codigo: ApiErrorCode;

  @ApiPropertyOptional({
    type: [RosterRowErrorDto],
  })
  filas?: RosterRowErrorDto[];
}
