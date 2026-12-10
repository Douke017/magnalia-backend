import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import {
  PROCESSING_ISSUE_CODES,
  type ProcessingIssueCode,
} from '../constants/app.constants.js';

@ApiSchema({ name: 'IncidenciaProceso' })
export class ProcessingIssueDto {
  @ApiProperty({
    enum: PROCESSING_ISSUE_CODES,
  })
  codigo: ProcessingIssueCode;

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
