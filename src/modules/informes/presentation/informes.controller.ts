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
  ApiErrorConCodigoDto,
  type ErrorApiCodigo,
} from '../../../common/dto/api-error-con-codigo.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedDocente } from '../../auth/application/types/auth.types.js';
import { DocenteActual } from '../../auth/presentation/decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import {
  InformeNoDisponibleError,
  InformePendienteError,
  InformesService,
  RecursoInformeNoEncontradoError,
} from '../application/informes.service.js';

const DISPOSITION_EXAMPLE = 'attachment; filename="informe-cuadernillo.pdf"';

function errorHttp(
  statusCode: HttpStatus,
  codigo: ErrorApiCodigo,
  message: string,
): HttpException {
  return new HttpException({ statusCode, codigo, message }, statusCode);
}

@ApiTags('Informe')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller(
  'paralelos/:id/examenes/:examenId/cuadernillos/:cuadernilloId/informe',
)
export class InformesController {
  constructor(private readonly informes: InformesService) {}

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
    type: ApiErrorConCodigoDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesión ausente, vencida o revocada.',
    type: ApiErrorConCodigoDto,
  })
  @ApiNotFoundResponse({
    description: 'Recurso inexistente o ajeno, con la misma respuesta.',
    type: ApiErrorConCodigoDto,
  })
  @ApiConflictResponse({
    description: 'Conflicto de negocio, de versión o etapa.',
    type: ApiErrorConCodigoDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: ApiErrorConCodigoDto,
  })
  async descargarInforme(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', UuidParamPipe) examenId: string,
    @Param('cuadernilloId', UuidParamPipe) cuadernilloId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    try {
      const pdf = await this.informes.descargar({
        docenteId: docente.id,
        paraleloId,
        examenId,
        cuadernilloId,
      });
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      return new StreamableFile(pdf.stream, {
        type: 'application/pdf',
        disposition: `attachment; filename="informe-cuadernillo-${cuadernilloId}-v${pdf.version}.pdf"`,
        length: pdf.contentLength,
      });
    } catch (error) {
      if (error instanceof RecursoInformeNoEncontradoError) {
        throw errorHttp(
          HttpStatus.NOT_FOUND,
          'RECURSO_NO_ENCONTRADO',
          'El recurso solicitado no existe o no pertenece al docente autenticado.',
        );
      }
      if (error instanceof InformePendienteError) {
        throw errorHttp(
          HttpStatus.CONFLICT,
          'INFORME_PENDIENTE',
          'El informe todavía no está disponible.',
        );
      }
      if (error instanceof InformeNoDisponibleError) {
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
