import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import { ApiErrorConCodigoDto } from '../../../common/dto/api-error-con-codigo.dto.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import { BaseAcademicaService } from '../application/base-academica.service.js';
import { SemestreDto } from './dto/base-academica.dto.js';

@ApiTags('Base académica')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller('semestres')
export class SemestresController {
  constructor(private readonly baseAcademicaService: BaseAcademicaService) {}

  @Get()
  @ApiOperation({
    operationId: 'listarSemestresFase1',
    summary: 'Listar semestres registrados',
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: SemestreDto,
    isArray: true,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesión ausente, vencida o revocada.',
    type: ApiErrorConCodigoDto,
  })
  listarSemestres(): SemestreDto[] {
    return this.baseAcademicaService.listarSemestres();
  }
}
