import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Body,
  type CallHandler,
  Controller,
  type ExecutionContext,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  OnApplicationShutdown,
  Param,
  Post,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { diskStorage } from 'multer';
import type { Observable } from 'rxjs';
import {
  API_PREFIX,
  HTTP_ERROR_MESSAGES,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import {
  ApiErrorConCodigoDto,
  type ErrorApiCodigo,
} from '../../../common/dto/api-error-con-codigo.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import { ENUNCIADO_MAX_FILE_BYTES } from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import type { AuthenticatedDocente } from '../../auth/application/types/auth.types.js';
import { DocenteActual } from '../../auth/presentation/decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import { ExamenesService } from '../application/examenes.service.js';
import {
  ArchivoEnunciadoGrandeError,
  ClaveIdempotenciaReutilizadaError,
  DependenciaExamenNoDisponibleError,
  type ExamenDetalle,
  type ExamenResumen,
  RecursoExamenNoEncontradoError,
  ReintentoNoDisponibleError,
  SolicitudExamenInvalidaError,
  TipoArchivoEnunciadoInvalidoError,
} from '../application/types/examenes.types.js';
import {
  CargaEnunciado,
  CargaEnunciadoBodyDto,
  DetalleExamenFase1Dto,
  ExamenFase1Dto,
} from './dto/examenes.dto.js';

let privateEnunciadoTempDir: string | null = null;

function ensurePrivateEnunciadoTempDir(): string {
  if (privateEnunciadoTempDir && existsSync(privateEnunciadoTempDir)) {
    return privateEnunciadoTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-enunciado-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateEnunciadoTempDir = dir;
  return dir;
}

function cleanupPrivateEnunciadoTempDir(): void {
  if (!privateEnunciadoTempDir) {
    return;
  }
  const dir = privateEnunciadoTempDir;
  privateEnunciadoTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operacion: 'POST /api/paralelos/:id/examenes',
      evento: 'limpieza_temporal_fallida',
      statusCode: HttpStatus.OK,
      motivo: 'temp_dir_cleanup_failed',
    });
  }
}

function createEnunciadoDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateEnunciadoTempDir());
      } catch (error) {
        cb(error as Error, '');
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `${randomUUID()}.upload`);
    },
  });
}

/**
 * Garantiza la eliminacion del archivo temporal subido por Multer incluso
 * cuando un pipe (UuidParamPipe o ValidationPipe) rechaza la solicitud antes
 * de entrar al controlador.
 */
@Injectable()
class EnunciadoTempCleanupInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { file?: Express.Multer.File }>();
    const response = http.getResponse<Response>();

    response.once('close', () => {
      const uploadedPath = request.file?.path;
      if (!uploadedPath) {
        return;
      }
      void rm(uploadedPath, { force: true }).catch(() => {
        SafeLogger.warn({
          operacion: 'POST /api/paralelos/:id/examenes',
          evento: 'limpieza_temporal_fallida',
          statusCode: response.statusCode,
          motivo: 'temp_file_cleanup_failed',
        });
      });
    });

    return next.handle();
  }
}

const examenIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.EXAMEN_UUID_INVALIDO,
);

function buildApiErrorException(
  statusCode: HttpStatus,
  codigo: ErrorApiCodigo,
  message: string,
): HttpException {
  const body: ApiErrorConCodigoDto = { statusCode, message, codigo };
  return new HttpException(body, statusCode);
}

function translateExamenesError(error: unknown): never {
  if (error instanceof RecursoExamenNoEncontradoError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof SolicitudExamenInvalidaError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof ClaveIdempotenciaReutilizadaError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CLAVE_REUTILIZADA',
      error.message,
    );
  }
  if (error instanceof ReintentoNoDisponibleError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'REINTENTO_NO_DISPONIBLE',
      error.message,
    );
  }
  if (error instanceof ArchivoEnunciadoGrandeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof TipoArchivoEnunciadoInvalidoError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof DependenciaExamenNoDisponibleError) {
    throw buildApiErrorException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

function buildExamenLocation(paraleloId: string, examenId: string): string {
  return `/${API_PREFIX}/paralelos/${paraleloId}/examenes/${examenId}`;
}

function mapResumenDto(item: ExamenResumen): ExamenFase1Dto {
  return {
    id: item.id,
    elementoId: item.elementoId,
    titulo: item.titulo,
    puntajeMaximo: item.puntajeMaximo,
    estadoReferencia: item.estadoReferencia,
    actualizadoEn: item.actualizadoEn,
  };
}

function mapDetalleDto(detail: ExamenDetalle): DetalleExamenFase1Dto {
  return {
    id: detail.id,
    elementoId: detail.elementoId,
    titulo: detail.titulo,
    puntajeMaximo: detail.puntajeMaximo,
    estadoReferencia: detail.estadoReferencia,
    actualizadoEn: detail.actualizadoEn,
    referenciaVersion: detail.referenciaVersion,
    referencia: detail.referencia.map((ejercicio) => ({
      ejercicio: ejercicio.ejercicio,
      pasos: ejercicio.pasos.map((paso) => ({
        numero: paso.numero,
        latex: paso.latex,
      })),
    })),
    incidencia: detail.incidencia.map((inc) => ({
      codigo: inc.codigo,
      mensaje: inc.mensaje,
      reintentable: inc.reintentable,
    })),
  };
}

@ApiTags('Examen')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller('paralelos/:id/examenes')
export class ExamenesController implements OnApplicationShutdown {
  constructor(private readonly examenesService: ExamenesService) {}

  onApplicationShutdown(): void {
    cleanupPrivateEnunciadoTempDir();
  }

  @Get()
  @ApiOperation({
    operationId: 'listarExamenesFase1',
    summary: 'Consultar exámenes del paralelo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: ExamenFase1Dto,
    isArray: true,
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
  listarExamenes(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
  ): ExamenFase1Dto[] {
    try {
      return this.examenesService
        .listarExamenes(docente.id, paraleloId)
        .map(mapResumenDto);
    } catch (error) {
      translateExamenesError(error);
    }
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(
    FileInterceptor('archivo', {
      storage: createEnunciadoDiskStorage(),
      limits: {
        fileSize: ENUNCIADO_MAX_FILE_BYTES,
        files: 1,
        fields: 3,
        fieldSize: 4096,
      },
    }),
    EnunciadoTempCleanupInterceptor,
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CargaEnunciado })
  @ApiOperation({
    operationId: 'registrarExamenFase1',
    summary: 'Guardar el enunciado y aceptar su preparación',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'UUID generado por el cliente y reutilizado para el mismo intento.',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiAcceptedResponse({
    description:
      'Archivo y trabajo confirmados, o estado del examen ya aceptado.',
    type: ExamenFase1Dto,
    headers: {
      Location: {
        description: 'Ruta relativa de consulta del recurso aceptado.',
        schema: { type: 'string' },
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
  @ApiPayloadTooLargeResponse({
    description: 'Archivo o lote supera el límite.',
    type: ApiErrorConCodigoDto,
  })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Tipo de contenido incompatible.',
    type: ApiErrorConCodigoDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: ApiErrorConCodigoDto,
  })
  async registrarExamen(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Headers('idempotency-key') rawIdempotencyKey: string | string[] | undefined,
    @Body() body: CargaEnunciadoBodyDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ExamenFase1Dto> {
    if (
      typeof rawIdempotencyKey !== 'string' ||
      !isValidUuid(rawIdempotencyKey.trim())
    ) {
      throw buildApiErrorException(
        HttpStatus.BAD_REQUEST,
        'SOLICITUD_INVALIDA',
        'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }

    if (!file) {
      throw buildApiErrorException(
        HttpStatus.BAD_REQUEST,
        'SOLICITUD_INVALIDA',
        'Debe adjuntar el enunciado en el campo archivo.',
      );
    }

    try {
      const examen = await this.examenesService.registrarExamen({
        docenteId: docente.id,
        paraleloId,
        idempotencyKey: rawIdempotencyKey.trim(),
        elementoId: body.elementoId,
        titulo: body.titulo,
        puntajeMaximo: body.puntajeMaximo ?? null,
        filePath: file.path,
        declaredMimeType: file.mimetype,
      });

      res.setHeader('Location', buildExamenLocation(paraleloId, examen.id));
      return mapResumenDto(examen);
    } catch (error) {
      translateExamenesError(error);
    } finally {
      await rm(file.path, { force: true }).catch(() => undefined);
    }
  }

  @Get(':examenId')
  @ApiOperation({
    operationId: 'obtenerExamenFase1',
    summary: 'Consultar el examen y su referencia',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: DetalleExamenFase1Dto,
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
  obtenerExamen(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
  ): DetalleExamenFase1Dto {
    try {
      return mapDetalleDto(
        this.examenesService.obtenerDetalleExamen(
          docente.id,
          paraleloId,
          examenId,
        ),
      );
    } catch (error) {
      translateExamenesError(error);
    }
  }

  @Get(':examenId/enunciado')
  @ApiOperation({
    operationId: 'descargarEnunciadoFase1',
    summary: 'Leer el enunciado original',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    headers: {
      'Content-Disposition': {
        description:
          'Visualizacion en linea con nombre seguro generado por el servidor.',
        schema: {
          type: 'string',
          example: 'inline; filename="enunciado-examen.pdf"',
        },
      },
      'Cache-Control': {
        description:
          'Prohibe almacenar binarios academicos en caches del navegador o intermediarios.',
        schema: {
          type: 'string',
          example: 'no-store',
        },
      },
      'X-Content-Type-Options': {
        description:
          'Desactiva MIME sniffing sobre archivos cargados por usuarios.',
        schema: {
          type: 'string',
          example: 'nosniff',
        },
      },
    },
    content: {
      'application/pdf': {
        schema: {
          type: 'string',
          format: 'binary',
        },
      },
      'image/jpeg': {
        schema: {
          type: 'string',
          format: 'binary',
        },
      },
      'image/png': {
        schema: {
          type: 'string',
          format: 'binary',
        },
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
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: ApiErrorConCodigoDto,
  })
  async descargarEnunciado(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    try {
      const download = await this.examenesService.descargarEnunciado(
        docente.id,
        paraleloId,
        examenId,
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      return new StreamableFile(download.stream, {
        type: download.mimeType,
        disposition: `inline; filename="${download.safeFileName}"`,
        length: download.contentLength,
      });
    } catch (error) {
      translateExamenesError(error);
    }
  }

  @Post(':examenId/reintentos')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'reintentarReferenciaFase1',
    summary: 'Retomar la etapa de referencia pendiente',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiAcceptedResponse({
    description: 'Respuesta exitosa.',
    type: ExamenFase1Dto,
    headers: {
      Location: {
        description: 'Ruta relativa de consulta del recurso aceptado.',
        schema: { type: 'string' },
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
  reintentarReferencia(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Res({ passthrough: true }) res: Response,
  ): ExamenFase1Dto {
    try {
      const examen = this.examenesService.reintentarReferencia(
        docente.id,
        paraleloId,
        examenId,
      );
      res.setHeader('Location', buildExamenLocation(paraleloId, examen.id));
      return mapResumenDto(examen);
    } catch (error) {
      translateExamenesError(error);
    }
  }
}
