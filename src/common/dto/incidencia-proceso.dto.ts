import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import {
  CODIGOS_INCIDENCIA_PROCESO,
  type CodigoIncidenciaProceso,
} from '../constants/app.constants.js';

@ApiSchema({ name: 'IncidenciaProceso' })
export class IncidenciaProcesoDto {
  @ApiProperty({
    enum: CODIGOS_INCIDENCIA_PROCESO,
  })
  codigo: CodigoIncidenciaProceso;

  @ApiProperty({
    type: 'string',
    minLength: 1,
    maxLength: 240,
  })
  mensaje: string;

  @ApiProperty({
    type: 'boolean',
  })
  reintentable: boolean;
}
