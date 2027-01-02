import { ApiProperty, ApiPropertyOptional, ApiSchema, getSchemaPath } from '@nestjs/swagger';
import { IsIn, IsString, Matches, ValidateIf } from 'class-validator';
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
import {
  MAX_ASSESSMENT_REASON_LENGTH,
  RESULT_ASSESSMENT_STATUSES,
  type ResultAssessment,
} from '../../application/types/booklets.types.js';

const PAGE_MIMES = ['image/jpeg', 'image/png'] as const;

@ApiSchema({ name: 'CargaCuadernillo' })
export class BookletUpload {
  @ApiPropertyOptional({ type: 'string', enum: ['true', 'false'] })
  hojasCompletas?: string;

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
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsIn(['true', 'false'], { message: 'hojasCompletas debe ser true o false.' })
  hojasCompletas?: string;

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

@ApiSchema({ name: 'RegionPaso' })
export class StepRegionDto {
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000 })
  x: number;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000 })
  y: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 1000 })
  ancho: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 1000 })
  alto: number;
}

@ApiSchema({ name: 'PasoTranscrito' })
export class TranscribedStepDto {
  @ApiPropertyOptional({type:'string',format:'uuid',description:'Presente solo si se admite corrección docente.'})
  pasoId?: string;
  @ApiPropertyOptional({type:'string',format:'uuid',nullable:true})
  ejercicioId?: string|null;
  @ApiPropertyOptional({type:'boolean'})
  corregido?: boolean;
  @ApiPropertyOptional({
    type: 'string',
    nullable: true,
    description: 'Lectura inicial del modelo cuando el paso fue corregido por el docente.',
  })
  latexOriginal?: string | null;
  @ApiPropertyOptional({
    type: () => StepRegionDto,
    nullable: true,
    description: 'Recuadro normalizado 0..1000 (x, y, ancho, alto) sobre la copia protegida.',
  })
  region?: StepRegionDto | null;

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
  @ApiPropertyOptional({type: Boolean, description: 'Disponible al listar. Se vuelve a comprobar al eliminar.'})
  puedeEliminar?: boolean;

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
  @ApiPropertyOptional({type:Boolean, description:'Permite revisar un ejercicio aun si no hay pasos transcritos.'})
  puedeCorregir?: boolean;

  @ApiProperty({ type: 'boolean' })
  hojasCompletas: boolean;

  @ApiProperty({
    type: 'object', nullable: true, selfRequired: true,
    required: ['referenciaVersion', 'cuadernilloVersion', 'puntajeMaximo', 'items', 'subtotal'],
    properties: {
      referenciaVersion: { type: 'string', format: 'uuid' },
      cuadernilloVersion: { type: 'integer', minimum: 1 },
      puntajeMaximo: { type: 'number', nullable: true },
      items: {
        type: 'array',
        items: {
          type: 'object',
          required: ['ejercicioId', 'ejercicio', 'estado', 'motivo', 'resultadoEsperado',
            'resultadoLeido', 'puntajeMaximo', 'puntos', 'evidencia'],
          properties: {
            ejercicioId: { type: 'string', format: 'uuid' },
            ejercicio: { type: 'string' },
            estado: { type: 'string', enum: [...RESULT_ASSESSMENT_STATUSES] },
            motivo: { type: 'string', maxLength: MAX_ASSESSMENT_REASON_LENGTH },
            resultadoEsperado: { type: 'string', nullable: true },
            resultadoLeido: { type: 'string', nullable: true },
            puntajeMaximo: { type: 'number', nullable: true },
            revisadoPorDocente: {type:'boolean'},
            comentarioDocente: { type: 'string', maxLength: 1000 },
            puntos: { type: 'number', nullable: true },
            evidencia: {
              type: 'object', nullable: true, required: ['pagina', 'paso'],
              properties: {
                pagina: { type: 'integer', minimum: 1 },
                paso: { type: 'integer', minimum: 1 },
                ejercicio: { type: 'string', description: 'Etiqueta de la transcripción cuando la línea no se pudo asociar con certeza.' },
              },
            },
          },
        },
      },
      subtotal: {
        type: 'object', nullable: true, required: ['puntos', 'puntajeMaximo'],
        properties: { puntos: { type: 'number' }, puntajeMaximo: { type: 'number' } },
      },
    },
  })
  valoracionPorResultado: ResultAssessment | null;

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
