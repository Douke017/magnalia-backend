import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import { CodedApiErrorDto } from '../../../common/dto/coded-api-error.dto.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { AcademicSetupService } from '../application/academic-setup.service.js';
import { TermDto } from './dto/academic-setup.dto.js';

@ApiTags('Base académica')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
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
  async listTerms(): Promise<TermDto[]> {
    return await this.academicSetupService.listTerms();
  }
}
