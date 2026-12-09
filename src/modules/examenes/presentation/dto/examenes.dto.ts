import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  ESTADOS_REFERENCIA,
  type EstadoReferencia,
} from '../../../../common/constants/app.constants.js';
import { IncidenciaProcesoDto } from '../../../../common/dto/incidencia-proceso.dto.js';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';

const STRICT_DECIMAL_REGEX = /^[+-]?\d+(\.\d+)?$/;

function parseOptionalPuntajeMaximo(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    if (!STRICT_DECIMAL_REGEX.test(trimmed)) {
      return Number.NaN;
    }
    return Number(trimmed);
  }
  return Number.NaN;
}

export class CargaEnunciado {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  elementoId: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 180,
  })
  titulo: string;

  @ApiProperty({
    type: 'string',
    format: 'binary',
  })
  archivo: string;

  @ApiPropertyOptional({
    type: 'number',
    minimum: 0,
    exclusiveMinimum: true,
    maximum: 1000,
  })
  puntajeMaximo?: number;
}

export class CargaEnunciadoBodyDto {
  @IsString()
  @Matches(UUID_REGEX, {
    message: 'elementoId debe ser un UUID valido.',
  })
  elementoId: string;

  @IsString()
  @MinLength(1)
  @MaxLength(180)
  titulo: string;

  @IsOptional()
  @Transform(({ value }) => parseOptionalPuntajeMaximo(value))
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'puntajeMaximo debe ser un numero valido.' },
  )
  @IsPositive({ message: 'puntajeMaximo debe ser mayor a 0.' })
  @Max(1000, { message: 'puntajeMaximo no puede superar 1000.' })
  puntajeMaximo?: number;
}

@ApiSchema({ name: 'PasoReferencia' })
export class PasoReferenciaDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  numero: number;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 9000,
  })
  latex: string;
}

@ApiSchema({ name: 'EjercicioReferencia' })
export class EjercicioReferenciaDto {
  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 80,
  })
  ejercicio: string;

  @ApiProperty({
    type: [PasoReferenciaDto],
    minItems: 1,
  })
  pasos: PasoReferenciaDto[];
}

export { IncidenciaProcesoDto };

@ApiSchema({ name: 'ExamenFase1' })
export class ExamenFase1Dto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  elementoId: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 180,
  })
  titulo: string;

  @ApiProperty({
    type: 'number',
    minimum: 0,
    exclusiveMinimum: true,
    maximum: 1000,
    nullable: true,
  })
  puntajeMaximo: number | null;

  @ApiProperty({
    enum: ESTADOS_REFERENCIA,
    enumName: 'EstadoReferencia',
  })
  estadoReferencia: EstadoReferencia;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
  })
  actualizadoEn: string;
}

@ApiSchema({ name: 'DetalleExamenFase1' })
export class DetalleExamenFase1Dto extends ExamenFase1Dto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
    nullable: true,
  })
  referenciaVersion: string | null;

  @ApiProperty({
    type: [EjercicioReferenciaDto],
  })
  referencia: EjercicioReferenciaDto[];

  @ApiProperty({
    type: [IncidenciaProcesoDto],
    maxItems: 1,
  })
  incidencia: IncidenciaProcesoDto[];
}
