import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import {
  CATEGORIAS_OBSERVACION,
  type CategoriaObservacion,
  ESTADOS_CUADERNILLO,
  type EstadoCuadernillo,
  LECTURAS_PASO,
  type LecturaPaso,
} from '../../../../common/constants/app.constants.js';
import { IncidenciaProcesoDto } from '../../../../common/dto/incidencia-proceso.dto.js';
import type { PaginaMimeType } from '../../../../common/validation/file-magic.js';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';

const PAGINA_MIMES = ['image/jpeg', 'image/png'] as const;

export class CargaCuadernillo {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  inscripcionId: string;

  @ApiProperty({
    type: 'array',
    items: {
      type: 'string',
      format: 'binary',
    },
    minItems: 1,
    maxItems: 10,
  })
  paginas: string[];
}

export class CargaCuadernilloBodyDto {
  @IsString()
  @Matches(UUID_REGEX, {
    message: 'inscripcionId debe ser un UUID valido.',
  })
  inscripcionId: string;
}

@ApiSchema({ name: 'PaginaRecibida' })
export class PaginaRecibidaDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  numero: number;

  @ApiProperty({
    type: 'string',
    enum: PAGINA_MIMES,
  })
  tipo: PaginaMimeType;
}

@ApiSchema({ name: 'PasoTranscrito' })
export class PasoTranscritoDto {
  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 80,
  })
  ejercicio: string;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  pagina: number;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  paso: number;

  @ApiProperty({
    type: 'string',
    nullable: true,
  })
  latex: string | null;

  @ApiProperty({
    type: 'string',
    enum: LECTURAS_PASO,
  })
  lectura: LecturaPaso;
}

@ApiSchema({ name: 'ObservacionFase1' })
export class ObservacionFase1Dto {
  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 80,
  })
  ejercicio: string;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  pagina: number;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  paso: number;

  @ApiProperty({
    type: 'string',
    enum: CATEGORIAS_OBSERVACION,
  })
  categoria: CategoriaObservacion;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 4000,
  })
  detalle: string;
}

@ApiSchema({ name: 'CuadernilloFase1' })
export class CuadernilloFase1Dto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  inscripcionId: string;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  version: number;

  @ApiProperty({
    enum: ESTADOS_CUADERNILLO,
    enumName: 'EstadoCuadernillo',
  })
  estado: EstadoCuadernillo;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
  })
  actualizadoEn: string;
}

@ApiSchema({ name: 'DetalleCuadernilloFase1' })
export class DetalleCuadernilloFase1Dto extends CuadernilloFase1Dto {
  @ApiProperty({
    type: [PaginaRecibidaDto],
    minItems: 1,
  })
  paginas: PaginaRecibidaDto[];

  @ApiProperty({
    type: [PasoTranscritoDto],
  })
  transcripcion: PasoTranscritoDto[];

  @ApiProperty({
    type: [ObservacionFase1Dto],
  })
  observaciones: ObservacionFase1Dto[];

  @ApiProperty({
    type: 'number',
    minimum: 0,
    maximum: 1000,
    nullable: true,
  })
  puntajeEstimado: number | null;

  @ApiProperty({
    type: 'number',
    minimum: 0,
    exclusiveMinimum: true,
    maximum: 1000,
    nullable: true,
  })
  puntajeMaximo: number | null;

  @ApiProperty({
    type: [IncidenciaProcesoDto],
    maxItems: 1,
  })
  incidencia: IncidenciaProcesoDto[];

  @ApiProperty({
    type: 'boolean',
  })
  informeDisponible: boolean;
}
