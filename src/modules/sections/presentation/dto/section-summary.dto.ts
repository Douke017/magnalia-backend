import { ApiSchema, ApiProperty } from '@nestjs/swagger';
import type {
  SubjectView,
  SectionView,
  TermView,
} from '../../application/types/section-view.js';

@ApiSchema({ name: 'MateriaResumenDto' })
export class SubjectSummaryDto implements SubjectView {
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

@ApiSchema({ name: 'SemestreResumenDto' })
export class TermSummaryDto implements TermView {
  @ApiProperty({
    description: 'Periodo academico del semestre.',
    example: '1-2026',
  })
  periodo: string;
}

@ApiSchema({ name: 'ParaleloResumenDto' })
export class SectionSummaryDto implements SectionView {
  @ApiProperty({
    description: 'Identificador interno UUID del paralelo.',
    format: 'uuid',
    example: 'aaaa1111-1111-4111-8111-111111111111',
  })
  id: string;

  @ApiProperty({
    description: 'Designacion del paralelo dentro de la materia y semestre.',
    example: 'Paralelo 1',
  })
  designacion: string;

  @ApiProperty({
    description: 'Datos de la materia del paralelo.',
    type: SubjectSummaryDto,
  })
  materia: SubjectSummaryDto;

  @ApiProperty({
    description: 'Semestre academico al que corresponde el paralelo.',
    type: TermSummaryDto,
  })
  semestre: TermSummaryDto;
}

export const SECTION_LIST_EXAMPLE: SectionSummaryDto[] = [
  {
    id: 'aaaa1111-1111-4111-8111-111111111111',
    designacion: 'Paralelo 1',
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
    designacion: 'Paralelo 2',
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
    designacion: 'Paralelo 1',
    materia: {
      codigo: 'MAT-102',
      nombre: 'Álgebra Lineal',
    },
    semestre: {
      periodo: '1-2026',
    },
  },
];

export const SECTION_DETAIL_EXAMPLE: SectionSummaryDto =
  SECTION_LIST_EXAMPLE[0];
