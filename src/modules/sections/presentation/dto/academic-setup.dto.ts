import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { UUID_REGEX } from '../../../../common/validation/uuid.js';

@ApiSchema({ name: 'SemestreFase1' })
export class TermDto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 32,
  })
  periodo: string;

  @ApiProperty({
    type: 'boolean',
    description:
      'Indica si el semestre corresponde al periodo academico vigente.',
  })
  vigente: boolean;
}

@ApiSchema({ name: 'AltaMateriaParaleloDto' })
export class CreateSectionSubjectDto {
  @ApiProperty({
    type: 'string',
    minLength: 7,
    maxLength: 7,
    pattern: '^[A-Z]{3}-\\d{3}$',
    example: 'MAT-101',
    description: 'Codigo institucional SIGLA-NNN (ej. MAT-101, FIS-202).',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  codigo: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 200,
    example: 'Cálculo II',
    description:
      'Nombre oficial solo con letras y espacios, opcionalmente seguido de nivel romano I-V.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  nombre: string;
}

@ApiSchema({ name: 'AltaParalelo' })
export class CreateSection {
  @ApiProperty({
    type: CreateSectionSubjectDto,
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => CreateSectionSubjectDto)
  materia: CreateSectionSubjectDto;

  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  @IsString()
  @Matches(UUID_REGEX, {
    message: 'semestreId debe ser un UUID valido.',
  })
  semestreId: string;

  @ApiProperty({
    type: 'string',
    minLength: 10,
    maxLength: 10,
    pattern: '^Paralelo [1-7]$',
    example: 'Paralelo 1',
    description: 'Designacion numerica cerrada entre Paralelo 1 y Paralelo 7.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  designacion: string;
}

@ApiSchema({ name: 'AltaElemento' })
export class CreateCompetencyItem {
  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 160,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  nombre: string;
}

@ApiSchema({ name: 'ElementoFase1' })
export class CompetencyItemDto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 160,
  })
  nombre: string;
}

@ApiSchema({ name: 'InscripcionFase1' })
export class EnrollmentDto {
  @ApiProperty({
    type: 'string',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 180,
  })
  nombre: string;

  @ApiProperty({
    type: 'string',
    format: 'email',
    maxLength: 254,
  })
  correo: string;
}

@ApiSchema({ name: 'ImportacionNomina' })
export class RosterUpload {
  @ApiProperty({
    type: 'string',
    format: 'binary',
  })
  archivo: string;
}

@ApiSchema({ name: 'ResultadoImportacion' })
export class RosterImportResult {
  @ApiProperty({
    type: 'integer',
    minimum: 0,
  })
  creadas: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
  })
  existentes: number;
}
