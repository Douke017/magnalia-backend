import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import { CodedApiErrorDto } from '../../../common/dto/coded-api-error.dto.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { AcademicSetupService } from '../application/academic-setup.service.js';
import { AcademicDependencyUnavailableError } from '../application/types/academic-setup.types.js';
import { TermDto } from './dto/academic-setup.dto.js';

@ApiTags('Base académica')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@UseGuards(TeacherAuthGuard)
@Controller('semestres')
export class TermsController {
  constructor(private readonly academicSetupService: AcademicSetupService) {}

  @Get()
  @ApiOperation({
    operationId: 'listarSemestresFase1',
    summary: 'Listar semestres registrados',
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: TermDto,
    isArray: true,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesión ausente, vencida o revocada.',
    type: CodedApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: CodedApiErrorDto,
  })
  async listTerms(): Promise<TermDto[]> {
    try {
      return await this.academicSetupService.listTerms();
    } catch (error) {
      if (error instanceof AcademicDependencyUnavailableError) {
        throw new HttpException(
          {
            statusCode: HttpStatus.SERVICE_UNAVAILABLE,
            codigo: 'DEPENDENCIA_NO_DISPONIBLE',
            message: error.message,
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }
}
