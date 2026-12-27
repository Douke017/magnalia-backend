import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';
import { SubjectSummaryDto as SectionSubjectDto } from './section-summary.dto.js';

export const EXAM_CYCLE_STATUSES = ['ABIERTO', 'REABIERTO', 'CERRADO'] as const;

@ApiSchema({ name: 'CriterioRubricaFase1' })
export class RubricCriterionDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  id: string;

  @ApiProperty({ type: 'string', example: 'GENERAL' })
  grupoCodigo: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  orden: number;

  @ApiProperty({ type: 'string', minLength: 1, maxLength: 120 })
  nombre: string;

  @ApiProperty({ type: 'string', minLength: 1, maxLength: 1000 })
  descripcion: string;

  @ApiProperty({ type: 'boolean' })
  activo: boolean;
}

@ApiSchema({ name: 'RubricaAsignaturaFase1' })
export class SubjectRubricDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  docenteMateriaId: string;

  @ApiProperty({ type: SectionSubjectDto })
  materia: SectionSubjectDto;

  @ApiProperty({ type: 'boolean' })
  confirmada: boolean;

  @ApiProperty({ type: 'string', format: 'date-time', nullable: true })
  confirmadaEn: string | null;

  @ApiProperty({ type: 'string', nullable: true })
  rubricaHash: string | null;

  @ApiProperty({ type: [RubricCriterionDto] })
  criterios: RubricCriterionDto[];
}

@ApiSchema({ name: 'SemestreResumenImpacto' })
export class ImpactTermSummaryDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  id: string;

  @ApiProperty({ type: 'string' })
  periodo: string;
}

@ApiSchema({ name: 'ExamenImpactadoFase1' })
export class ImpactExamItemDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  examenId: string;

  @ApiProperty({ type: 'string' })
  titulo: string;

  @ApiProperty({ type: 'string', format: 'uuid' })
  paraleloId: string;

  @ApiProperty({ type: 'string' })
  designacion: string;

  @ApiProperty({ enum: EXAM_CYCLE_STATUSES, enumName: 'EstadoCicloExamen' })
  estadoCiclo: (typeof EXAM_CYCLE_STATUSES)[number];

  @ApiProperty({ type: 'number', nullable: true })
  puntajeTotal: number | null;
}

@ApiSchema({ name: 'VistaPreviaImpactoRubricaFase1' })
export class RubricImpactPreviewDto {
  @ApiProperty({ type: 'string', description: 'Huella del semestre y los exámenes mostrados al docente.' })
  impactoHash: string;

  @ApiProperty({ enum: ['RUBRICA_ASIGNATURA'] })
  tipoCambio: 'RUBRICA_ASIGNATURA';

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

@ApiSchema({ name: 'EntradaCriterioRubrica' })
export class SaveRubricCriterionDto {
  @ApiPropertyOptional({ type: 'string', format: 'uuid' })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'id del criterio debe ser un UUID valido.' })
  id?: string;

  @ApiProperty({ type: 'string', minLength: 2, maxLength: 32, example: 'GENERAL' })
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  grupoCodigo: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  @IsInt()
  @Min(1)
  orden: number;

  @ApiProperty({ type: 'string', minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nombre: string;

  @ApiProperty({ type: 'string', minLength: 1, maxLength: 1000 })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  descripcion: string;

  @ApiProperty({ type: 'boolean' })
  @IsBoolean()
  activo: boolean;
}

@ApiSchema({ name: 'GuardarRubricaAsignatura' })
export class SaveSubjectRubricDto {
  @ApiPropertyOptional({ type: 'string', description: 'Huella de la vista previa que confirmó el docente.' })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @Matches(/^[a-f0-9]{64}$/u)
  impactoHashBase?: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    description: 'Huella SHA-256 vigente de la rubrica o null si aun no fue confirmada.',
  })
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/u, {
    message: 'rubricaHashBase debe ser un SHA-256 de 64 caracteres hexadecimales o null.',
  })
  rubricaHashBase: string | null;

  @ApiProperty({ type: [SaveRubricCriterionDto], minItems: 1, maxItems: 40 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => SaveRubricCriterionDto)
  criterios: SaveRubricCriterionDto[];
}

@ApiSchema({ name: 'ResultadoGuardarRubricaFase1' })
export class SavedSubjectRubricDto {
  @ApiProperty({ type: SubjectRubricDto })
  rubrica: SubjectRubricDto;

  @ApiProperty({ type: RubricImpactPreviewDto })
  impacto: RubricImpactPreviewDto;
}

@ApiSchema({ name: 'ConflictoRubricaAsignatura' })
export class SubjectRubricConflictDto {
  @ApiProperty({ type: 'integer', enum: [409] })
  statusCode: number;

  @ApiProperty({ type: 'string' })
  message: string;

  @ApiProperty({
    enum: ['RUBRICA_IMPACTO_OBSOLETO', 'RUBRICA_VERSION_OBSOLETA', 'CLAVE_REUTILIZADA'],
  })
  codigo: 'RUBRICA_IMPACTO_OBSOLETO' | 'RUBRICA_VERSION_OBSOLETA' | 'CLAVE_REUTILIZADA';

  @ApiPropertyOptional({ type: 'string', nullable: true })
  rubricaHashActual?: string | null;
}
