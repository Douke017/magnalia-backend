import { ApiProperty } from '@nestjs/swagger';

export class ApiErrorDto {
  @ApiProperty({
    description: 'Codigo de estado HTTP del error.',
    example: 404,
  })
  statusCode: number;

  @ApiProperty({
    description: 'Mensaje descriptivo del error.',
    example: 'Paralelo no encontrado.',
  })
  message: string;
}
