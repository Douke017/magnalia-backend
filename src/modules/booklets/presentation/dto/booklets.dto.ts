import { ApiProperty, ApiSchema, getSchemaPath } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import {
  OBSERVATION_CATEGORIES,
  type ObservationCategory,
  BOOKLET_STATUSES,
  type BookletStatus,
  STEP_READINGS,
  type StepReading,
} from '../../../../common/constants/app.constants.js';
import { ProcessingIssueDto } from '../../../../common/dto/processing-issue.dto.js';
import type { PageMimeType } from '../../../../common/validation/file-magic.js';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';
import { ReferenceExerciseDto } from '../../../exams/presentation/dto/exams.dto.js';

const PAGE_MIMES = ['image/jpeg', 'image/png'] as const;

@ApiSchema({ name: 'CargaCuadernillo' })
export class BookletUpload {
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

export class BookletUploadBodyDto {
  @IsString()
  @Matches(UUID_REGEX, {
    message: 'inscripcionId debe ser un UUID valido.',
  })
  inscripcionId: string;
}

@ApiSchema({ name: 'PaginaRecibida' })
export class ReceivedPageDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
  })
  numero: number;

  @ApiProperty({
    type: 'string',
    enum: PAGE_MIMES,
  })
  tipo: PageMimeType;
}

@ApiSchema({ name: 'PasoTranscrito' })
export class TranscribedStepDto {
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
    enum: STEP_READINGS,
  })
  lectura: StepReading;
}

@ApiSchema({ name: 'ObservacionFase1' })
export class Phase1ObservationDto {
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
    enum: OBSERVATION_CATEGORIES,
  })
  categoria: ObservationCategory;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 4000,
  })
  detalle: string;
}

@ApiSchema({ name: 'CuadernilloFase1' })
export class Phase1BookletDto {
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
    enum: BOOKLET_STATUSES,
    enumName: 'EstadoCuadernillo',
  })
  estado: BookletStatus;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
  })
  actualizadoEn: string;
}

@ApiSchema({ name: 'DetalleCuadernilloFase1' })
export class Phase1BookletDetailDto extends Phase1BookletDto {
  @ApiProperty({
    type: [ReceivedPageDto],
    minItems: 1,
  })
  paginas: ReceivedPageDto[];

  @ApiProperty({
    type: [TranscribedStepDto],
  })
  transcripcion: TranscribedStepDto[];

  @ApiProperty({
    type: [Phase1ObservationDto],
  })
  observaciones: Phase1ObservationDto[];

  @ApiProperty({
    type: 'object',
    nullable: true,
    selfRequired: true,
    required: ['referenciaVersion', 'cuadernilloVersion', 'ejercicios'],
    properties: {
      referenciaVersion: { type: 'string', format: 'uuid' },
      cuadernilloVersion: { type: 'integer', minimum: 1 },
      ejercicios: {
        type: 'array',
        items: { $ref: getSchemaPath(ReferenceExerciseDto) },
      },
    },
  })
  referenciaComparada: {
    referenciaVersion: string;
    cuadernilloVersion: number;
    ejercicios: ReferenceExerciseDto[];
  } | null;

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
    type: [ProcessingIssueDto],
    maxItems: 1,
  })
  incidencia: ProcessingIssueDto[];

  @ApiProperty({
    type: 'boolean',
  })
  informeDisponible: boolean;
}
