import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNumber,
  IsOptional,
  Min,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  REFERENCE_STATUSES,
  type ReferenceStatus,
} from '../../../../common/constants/app.constants.js';
import { ProcessingIssueDto } from '../../../../common/dto/processing-issue.dto.js';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';
import { SubjectSummaryDto as SectionSubjectDto } from '../../../sections/presentation/dto/section-summary.dto.js';
import {
  EXAM_CYCLE_STATUSES,
  ImpactExamItemDto,
  ImpactTermSummaryDto,
} from '../../../sections/presentation/dto/subject-rubric.dto.js';
import type {
  ExamCycleStatus,
  ResultCriterion,
} from '../../application/types/exams.types.js';
import { resultCriterionSchema } from './reference-criterion.schema.js';

const STRICT_DECIMAL_REGEX = /^[+-]?\d+(\.\d+)?$/;

function parseOptionalMaximumScore(value: unknown): unknown {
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

@ApiSchema({ name: 'CargaEnunciado' })
export class StatementUpload {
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
    maximum: 100,
    description: 'Puntaje máximo con hasta dos decimales. Cero u omisión indican que no hay escala numérica.',
  })
  puntajeMaximo?: number;
}

export class StatementUploadBodyDto {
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
  @Transform(({ value }) => parseOptionalMaximumScore(value))
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'puntajeMaximo debe ser un numero valido.' },
  )
  @Min(0, { message: 'El puntaje máximo no puede ser negativo.' })
  @Max(100, { message: 'El puntaje máximo no puede superar 100.' })
  puntajeMaximo?: number;
}

@ApiSchema({ name: 'PasoReferencia' })
export class ReferenceStepDto {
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
export class ReferenceExerciseDto {
  @ApiPropertyOptional({ type: String, maxLength: 9000 })
  enunciado?: string;

  @ApiProperty({ ...resultCriterionSchema, selfRequired: true })
  criterioResultado: ResultCriterion | null;

  @ApiProperty({ type: String, format: 'uuid' })
  ejercicioId: string;

  @ApiProperty({ type: String })
  claveEjercicio: string;

  @ApiProperty({ type: String, nullable: true })
  clavePadre: string | null;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 80,
  })
  ejercicio: string;

  @ApiProperty({
    type: [ReferenceStepDto],
    minItems: 1,
  })
  pasos: ReferenceStepDto[];
}

export { ProcessingIssueDto };

@ApiSchema({ name: 'ExamenFase1' })
export class Phase1ExamDto {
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
    enum: REFERENCE_STATUSES,
    enumName: 'EstadoReferencia',
  })
  estadoReferencia: ReferenceStatus;

  @ApiPropertyOptional({
    enum: EXAM_CYCLE_STATUSES,
    enumName: 'EstadoCicloExamen',
  })
  estadoCiclo?: ExamCycleStatus;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
  })
  actualizadoEn: string;
}

@ApiSchema({ name: 'DetalleExamenFase1' })
export class Phase1ExamDetailDto extends Phase1ExamDto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
    nullable: true,
  })
  referenciaVersion: string | null;

  @ApiProperty({
    type: [ReferenceExerciseDto],
  })
  referencia: ReferenceExerciseDto[];

  @ApiProperty({
    type: [ProcessingIssueDto],
    maxItems: 1,
  })
  incidencia: ProcessingIssueDto[];
}

@ApiSchema({ name: 'VistaPreviaImpactoPonderacionFase1' })
export class WeightImpactPreviewDto {
  @ApiProperty({ enum: ['PONDERACION_EXAMEN'] })
  tipoCambio: 'PONDERACION_EXAMEN';

  @ApiProperty({ type: 'string', format: 'uuid' })
  docenteMateriaId: string;

  @ApiProperty({ type: SectionSubjectDto })
  materia: SectionSubjectDto;

  @ApiProperty({ type: ImpactTermSummaryDto, nullable: true })
  semestreVigente: ImpactTermSummaryDto | null;

  @ApiProperty({ type: [ImpactExamItemDto] })
  afectados: ImpactExamItemDto[];

  @ApiProperty({ type: [ImpactExamItemDto] })
  excluidosCerrados: ImpactExamItemDto[];
}
