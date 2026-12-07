import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ERROR_FILA_NOMINA_CODIGOS,
  type ErrorFilaNominaCodigo,
} from '../constants/app.constants.js';

export const ERROR_API_CODIGOS = [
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

export type ErrorApiCodigo = (typeof ERROR_API_CODIGOS)[number];

@ApiSchema({ name: 'ErrorFilaNomina' })
export class ErrorFilaNominaDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    description:
      'Numero de fila fisica base 1 del archivo. Usa fila 1 para CABECERA_INVALIDA y NOMINA_VACIA.',
  })
  fila: number;

  @ApiProperty({
    enum: ERROR_FILA_NOMINA_CODIGOS,
    description: 'Codigo estable del motivo de rechazo en esa fila.',
  })
  codigo: ErrorFilaNominaCodigo;
}

@ApiSchema({ name: 'ErrorFase1' })
export class ApiErrorConCodigoDto {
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
    enum: ERROR_API_CODIGOS,
  })
  codigo: ErrorApiCodigo;

  @ApiPropertyOptional({
    type: [ErrorFilaNominaDto],
  })
  filas?: ErrorFilaNominaDto[];
}
