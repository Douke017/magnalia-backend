import {
  Controller,
  Get,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCookieAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  HTTP_ERROR_MESSAGES,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import { ApiErrorDto } from '../../../common/dto/api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedDocente } from '../../auth/application/types/auth.types.js';
import { DocenteActual } from '../../auth/presentation/decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import { ParalelosService } from '../application/paralelos.service.js';
import {
  PARALELO_DETALLE_EJEMPLO,
  PARALELO_LISTA_EJEMPLO,
  ParaleloResumenDto,
} from './dto/paralelo-resumen.dto.js';

@ApiTags('Paralelos')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller('paralelos')
export class ParalelosController {
  constructor(private readonly paralelosService: ParalelosService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar los paralelos asignados al docente autenticado',
    description:
      'Devuelve las asignaciones vigentes del docente determinado por la sesion validada en el servidor, incluyendo la lista vacia cuando no tiene paralelos.',
  })
  @ApiOkResponse({
    description: 'Lista de paralelos asignados al docente autenticado.',
    type: ParaleloResumenDto,
    isArray: true,
    example: PARALELO_LISTA_EJEMPLO,
  })
  @ApiUnauthorizedResponse({
    description: 'Sesion docente ausente, expirada o revocada.',
    type: ApiErrorDto,
    example: {
      statusCode: 401,
      message: HTTP_ERROR_MESSAGES.SESION_REQUERIDA,
    },
  })
  listarMisParalelos(
    @DocenteActual() docente: AuthenticatedDocente,
  ): ParaleloResumenDto[] {
    return this.paralelosService.listarAsignaciones(docente.id);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Obtener el detalle de un paralelo asignado',
    description:
      'Devuelve el detalle de un paralelo si pertenece al docente autenticado. Un paralelo ajeno o inexistente devuelve el mismo error 404 para preservar la confidencialidad.',
  })
  @ApiParam({
    name: 'id',
    description: 'Identificador UUID del paralelo.',
    schema: { type: 'string', format: 'uuid' },
    example: PARALELO_DETALLE_EJEMPLO.id,
  })
  @ApiOkResponse({
    description: 'Detalle del paralelo asignado al docente autenticado.',
    type: ParaleloResumenDto,
    example: PARALELO_DETALLE_EJEMPLO,
  })
  @ApiBadRequestResponse({
    description: 'El parametro id no tiene formato UUID valido.',
    type: ApiErrorDto,
    example: {
      statusCode: 400,
      message: HTTP_ERROR_MESSAGES.UUID_INVALIDO,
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
      message: HTTP_ERROR_MESSAGES.PARALELO_NO_ENCONTRADO,
    },
  })
  obtenerDetalleParalelo(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
  ): ParaleloResumenDto {
    const paralelo = this.paralelosService.obtenerDetalle(
      docente.id,
      paraleloId,
    );
    if (!paralelo) {
      throw new NotFoundException(HTTP_ERROR_MESSAGES.PARALELO_NO_ENCONTRADO);
    }
    return paralelo;
  }
}
