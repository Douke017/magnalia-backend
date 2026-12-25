import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import {
  CodedApiErrorDto,
  type ApiErrorCode,
} from '../../../common/dto/coded-api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import {
  ReportUnavailableError,
  ReportPendingError,
  ReportsService,
  ReportNotFoundError,
} from '../application/reports.service.js';

const DISPOSITION_EXAMPLE = 'attachment; filename="informe-cuadernillo.pdf"';

function errorHttp(
  statusCode: HttpStatus,
  code: ApiErrorCode,
  message: string,
): HttpException {
  return new HttpException({ statusCode, codigo: code, message }, statusCode);
}

@ApiTags('Informe')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@UseGuards(TeacherAuthGuard)
@Controller(
  'paralelos/:id/examenes/:examenId/cuadernillos/:cuadernilloId/informe',
)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @ApiOperation({
    operationId: 'descargarInformeFase1',
    summary: 'Descargar el PDF de revisión docente',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'examenId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({
    name: 'cuadernilloId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
    headers: {
      'Content-Disposition': {
        description: 'Descarga con nombre seguro generado por el servidor.',
        schema: { type: 'string', example: DISPOSITION_EXAMPLE },
      },
      'Cache-Control': {
        description:
          'Prohibe almacenar binarios academicos en caches del navegador o intermediarios.',
        schema: { type: 'string', example: 'no-store' },
      },
      'X-Content-Type-Options': {
        description: 'Desactiva MIME sniffing sobre archivos generados.',
        schema: { type: 'string', example: 'nosniff' },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Entrada, UUID o asociación inválida.',
    type: CodedApiErrorDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesión ausente, vencida o revocada.',
    type: CodedApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Recurso inexistente o ajeno, con la misma respuesta.',
    type: CodedApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'Conflicto de negocio, de versión o etapa.',
    type: CodedApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: CodedApiErrorDto,
  })
  async downloadReport(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', UuidParamPipe) examId: string,
    @Param('cuadernilloId', UuidParamPipe) bookletId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    try {
      const pdf = await this.reports.download({
        teacherId: teacher.id,
        sectionId,
        examId,
        bookletId,
      });
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      return new StreamableFile(pdf.stream, {
        type: 'application/pdf',
        disposition: `attachment; filename="informe-cuadernillo-${bookletId}-v${pdf.version}.pdf"`,
        length: pdf.contentLength,
      });
    } catch (error) {
      if (error instanceof ReportNotFoundError) {
        throw errorHttp(
          HttpStatus.NOT_FOUND,
          'RECURSO_NO_ENCONTRADO',
          'El recurso solicitado no existe o no pertenece al docente autenticado.',
        );
      }
      if (error instanceof ReportPendingError) {
        throw errorHttp(
          HttpStatus.CONFLICT,
          'INFORME_PENDIENTE',
          'El informe todavía no está disponible.',
        );
      }
      if (error instanceof ReportUnavailableError) {
        throw errorHttp(
          HttpStatus.SERVICE_UNAVAILABLE,
          'DEPENDENCIA_NO_DISPONIBLE',
          'Dependencia temporalmente indisponible. Intente nuevamente.',
        );
      }
      throw error;
    }
  }
}
