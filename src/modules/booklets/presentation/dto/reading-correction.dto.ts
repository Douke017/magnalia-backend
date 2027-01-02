import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsObject,
  IsDateString,
  MinLength,
  IsNumber,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

@ApiSchema({ name: 'PuntajeCorreccion' })
export class ReadingScoreDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  @IsUUID()
  ejercicioId!: string;

  @ApiProperty({ type: 'number', minimum: 0, maximum: 1000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000)
  puntos!: number;

  @ApiPropertyOptional({
    type: 'string',
    maxLength: 1000,
    description: 'Retroalimentación en texto plano. Omitir para conservarla o enviar texto vacío para quitarla.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(1000)
  comentarioDocente?: string;
}

@ApiSchema({ name: 'ExpresionCorregida' })
export class StepReadingDto {
  @ApiProperty({ type: 'string', format: 'uuid' })
  @IsUUID()
  pasoId!: string;

  @ApiProperty({ type: 'string', minLength: 1, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  latex!: string;
}

@ApiSchema({ name: 'CorreccionLectura' })
export class ReadingCorrectionDto {
  @ApiProperty({ type: 'string', format: 'date-time' })
  @IsDateString()
  actualizadoEnBase!: string;

  @ApiPropertyOptional({
    type: StepReadingDto,
    description:
      'Solo la expresión de un paso existente. Conserva su ejercicio original.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => StepReadingDto)
  lectura?: StepReadingDto;

  @ApiPropertyOptional({
    type: ReadingScoreDto,
    description: 'Puntaje de un ejercicio. Puede registrarse sin una lectura.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => ReadingScoreDto)
  puntaje?: ReadingScoreDto;
}
