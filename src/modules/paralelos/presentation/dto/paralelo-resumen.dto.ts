import { ApiProperty } from '@nestjs/swagger';
import type {
  MateriaLectura,
  ParaleloLectura,
  SemestreLectura,
} from '../../application/types/paralelo-lectura.js';

export class MateriaResumenDto implements MateriaLectura {
  @ApiProperty({
    description: 'Codigo unico de la materia.',
    example: 'MAT-101',
  })
  codigo: string;

  @ApiProperty({
    description: 'Nombre oficial de la materia.',
    example: 'Cálculo I',
  })
  nombre: string;
}

export class SemestreResumenDto implements SemestreLectura {
  @ApiProperty({
    description: 'Periodo academico del semestre.',
    example: '1-2026',
  })
  periodo: string;
}

export class ParaleloResumenDto implements ParaleloLectura {
  @ApiProperty({
    description: 'Identificador interno UUID del paralelo.',
    format: 'uuid',
    example: 'aaaa1111-1111-4111-8111-111111111111',
  })
  id: string;

  @ApiProperty({
    description: 'Designacion del paralelo dentro de la materia y semestre.',
    example: 'Paralelo A',
  })
  designacion: string;

  @ApiProperty({
    description: 'Datos de la materia del paralelo.',
    type: MateriaResumenDto,
  })
  materia: MateriaResumenDto;

  @ApiProperty({
    description: 'Semestre academico al que corresponde el paralelo.',
    type: SemestreResumenDto,
  })
  semestre: SemestreResumenDto;
}

export const PARALELO_LISTA_EJEMPLO: ParaleloResumenDto[] = [
  {
    id: 'aaaa1111-1111-4111-8111-111111111111',
    designacion: 'Paralelo A',
    materia: {
      codigo: 'MAT-101',
      nombre: 'Cálculo I',
    },
    semestre: {
      periodo: '1-2026',
    },
  },
  {
    id: 'aaaa2222-2222-4222-8222-222222222222',
    designacion: 'Paralelo B',
    materia: {
      codigo: 'MAT-101',
      nombre: 'Cálculo I',
    },
    semestre: {
      periodo: '1-2026',
    },
  },
  {
    id: 'bbbb1111-1111-4111-8111-111111111111',
    designacion: 'Paralelo A',
    materia: {
      codigo: 'MAT-102',
      nombre: 'Álgebra Lineal',
    },
    semestre: {
      periodo: '1-2026',
    },
  },
];

export const PARALELO_DETALLE_EJEMPLO: ParaleloResumenDto =
  PARALELO_LISTA_EJEMPLO[0];
