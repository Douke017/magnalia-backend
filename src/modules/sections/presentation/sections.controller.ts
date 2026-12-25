import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  HTTP_ERROR_MESSAGES,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import { ApiErrorDto } from '../../../common/dto/api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { SectionsService } from '../application/sections.service.js';
import { AcademicDependencyUnavailableError } from '../application/types/academic-setup.types.js';
import {
  SECTION_DETAIL_EXAMPLE,
  SECTION_LIST_EXAMPLE,
  SectionSummaryDto,
} from './dto/section-summary.dto.js';

@ApiTags('Paralelos')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@ApiServiceUnavailableResponse({
  description: 'Dependencia temporalmente indisponible.',
  type: ApiErrorDto,
})
@UseGuards(TeacherAuthGuard)
@Controller('paralelos')
export class SectionsController {
  constructor(private readonly sectionsService: SectionsService) {}

  @Get()
  @ApiOperation({
    operationId: 'ParalelosController_listarMisParalelos',
    summary: 'Listar los paralelos asignados al docente autenticado',
    description:
      'Devuelve los paralelos asignados del docente determinado por la sesion validada en el servidor, incluyendo la lista vacia cuando no tiene paralelos.',
  })
  @ApiOkResponse({
    description: 'Lista de paralelos asignados al docente autenticado.',
    type: SectionSummaryDto,
    isArray: true,
    example: SECTION_LIST_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesion docente ausente, expirada o revocada.',
    type: ApiErrorDto,
    example: {
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
    },
  })
  async listMySections(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
  ): Promise<SectionSummaryDto[]> {
    try {
      return await this.sectionsService.listAssignments(teacher.id);
    } catch (error) {
      if (error instanceof AcademicDependencyUnavailableError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'ParalelosController_obtenerDetalleParalelo',
    summary: 'Obtener el detalle de un paralelo asignado',
    description:
      'Devuelve el detalle de un paralelo si pertenece al docente autenticado. Un paralelo ajeno o inexistente devuelve el mismo error 404 para preservar la confidencialidad.',
  })
  @ApiParam({
    name: 'id',
    description: 'Identificador UUID del paralelo.',
    schema: { type: 'string', format: 'uuid' },
    example: SECTION_DETAIL_EXAMPLE.id,
  })
  @ApiOkResponse({
    description: 'Detalle del paralelo asignado al docente autenticado.',
    type: SectionSummaryDto,
    example: SECTION_DETAIL_EXAMPLE,
  })
  @ApiBadRequestResponse({
    description: 'El parametro id no tiene formato UUID valido.',
    type: ApiErrorDto,
    example: {
      statusCode: 400,
      message: HTTP_ERROR_MESSAGES.UUID_INVALID,
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Sesion docente ausente, expirada o revocada.',
    type: ApiErrorDto,
    example: {
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
    },
  })
  @ApiNotFoundResponse({
    description:
      'Paralelo inexistente o asignado a otro docente (misma respuesta para ambos casos).',
    type: ApiErrorDto,
    example: {
      statusCode: 404,
      message: HTTP_ERROR_MESSAGES.SECTION_NOT_FOUND,
    },
  })
  async getSectionDetail(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<SectionSummaryDto> {
    try {
      const section = await this.sectionsService.getDetail(
        teacher.id,
        sectionId,
      );
      if (!section) {
        throw new NotFoundException(HTTP_ERROR_MESSAGES.SECTION_NOT_FOUND);
      }
      return section;
    } catch (error) {
      if (error instanceof AcademicDependencyUnavailableError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }
}
