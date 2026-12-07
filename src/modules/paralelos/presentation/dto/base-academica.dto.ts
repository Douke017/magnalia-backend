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
export class SemestreDto {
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
}

export class AltaMateriaParaleloDto {
  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 32,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  codigo: string;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 200,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  nombre: string;
}

export class AltaParalelo {
  @ApiProperty({
    type: AltaMateriaParaleloDto,
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AltaMateriaParaleloDto)
  materia: AltaMateriaParaleloDto;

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
    minLength: 1,
    maxLength: 60,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  designacion: string;
}

export class AltaElemento {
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
export class ElementoCompetenciaDto {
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
export class InscripcionDto {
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

export class ImportacionNomina {
  @ApiProperty({
    type: 'string',
    format: 'binary',
  })
  archivo: string;
}

export class ResultadoImportacion {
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
