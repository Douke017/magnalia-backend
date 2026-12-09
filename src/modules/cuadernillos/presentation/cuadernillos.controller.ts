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
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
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
import multer, { diskStorage, MulterError } from 'multer';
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
import { PositiveIntParamPipe } from '../../../common/pipes/positive-int-param.pipe.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import {
  CUADERNILLO_MAX_FOTO_BYTES,
  CUADERNILLO_MAX_PAGINAS,
} from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import type { AuthenticatedDocente } from '../../auth/application/types/auth.types.js';
import { DocenteActual } from '../../auth/presentation/decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import { CuadernillosService } from '../application/cuadernillos.service.js';
import {
  ArchivoCuadernilloGrandeError,
  ClaveIdempotenciaCuadernilloReutilizadaError,
  type CuadernilloDetalle,
  type CuadernilloResumen,
  DependenciaCuadernilloNoDisponibleError,
  RecursoCuadernilloNoEncontradoError,
  ReintentoCuadernilloNoDisponibleError,
  SolicitudCuadernilloInvalidaError,
  TipoArchivoCuadernilloInvalidoError,
} from '../application/types/cuadernillos.types.js';
import {
  CargaCuadernillo,
  CargaCuadernilloBodyDto,
  CuadernilloFase1Dto,
  DetalleCuadernilloFase1Dto,
} from './dto/cuadernillos.dto.js';

let privateCuadernilloTempDir: string | null = null;

function ensurePrivateCuadernilloTempDir(): string {
  if (privateCuadernilloTempDir && existsSync(privateCuadernilloTempDir)) {
    return privateCuadernilloTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-cuadernillo-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateCuadernilloTempDir = dir;
  return dir;
}

function cleanupPrivateCuadernilloTempDir(): void {
  if (!privateCuadernilloTempDir) {
    return;
  }
  const dir = privateCuadernilloTempDir;
  privateCuadernilloTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operacion: 'POST /api/paralelos/:id/examenes/:examenId/cuadernillos',
      evento: 'limpieza_temporal_fallida',
      statusCode: HttpStatus.OK,
      motivo: 'temp_dir_cleanup_failed',
    });
  }
}

function createCuadernilloDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateCuadernilloTempDir());
      } catch (error) {
        cb(error as Error, '');
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `${randomUUID()}.upload`);
    },
  });
}

function buildApiErrorException(
  statusCode: HttpStatus,
  codigo: ErrorApiCodigo,
  message: string,
): HttpException {
  const body: ApiErrorConCodigoDto = { statusCode, message, codigo };
  return new HttpException(body, statusCode);
}

async function cleanupUploadedFiles(
  files: Express.Multer.File[] | undefined,
  statusCode: number,
): Promise<void> {
  if (!Array.isArray(files) || files.length === 0) {
    return;
  }
  for (const file of files) {
    if (!file.path) {
      continue;
    }
    await rm(file.path, { force: true }).catch(() => {
      SafeLogger.warn({
        operacion: 'POST /api/paralelos/:id/examenes/:examenId/cuadernillos',
        evento: 'limpieza_temporal_fallida',
        statusCode,
        motivo: 'temp_file_cleanup_failed',
      });
    });
  }
}

function translateMulterError(error: unknown): HttpException {
  if (error instanceof MulterError) {
    if (
      error.code === 'LIMIT_FILE_SIZE' ||
      error.code === 'LIMIT_FILE_COUNT' ||
      (error.code === 'LIMIT_UNEXPECTED_FILE' && error.field === 'paginas')
    ) {
      return buildApiErrorException(
        HttpStatus.PAYLOAD_TOO_LARGE,
        'ARCHIVO_GRANDE',
        'El lote de paginas supera los limites permitidos (hasta 10 fotos y 8 MiB por foto).',
      );
    }
    return buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      'La solicitud multipart contiene campos inesperados o excede los limites de formulario.',
    );
  }
  return buildApiErrorException(
    HttpStatus.BAD_REQUEST,
    'SOLICITUD_INVALIDA',
    'No fue posible interpretar el cuerpo multipart de la solicitud.',
  );
}

/**
 * Ejecuta Multer sobre el campo `paginas` (1..10 fotos, 8 MiB c/u), traduce
 * excesos de cantidad/tamano a 413 ARCHIVO_GRANDE y garantiza la eliminacion
 * de todos los temporales ante error de Multer, pipes o cierre anticipado.
 */
@Injectable()
class CuadernilloUploadInterceptor implements NestInterceptor {
  private readonly uploader = multer({
    storage: createCuadernilloDiskStorage(),
    limits: {
      fileSize: CUADERNILLO_MAX_FOTO_BYTES,
      files: CUADERNILLO_MAX_PAGINAS,
      fields: 1,
      fieldSize: 4096,
    },
  }).array('paginas', CUADERNILLO_MAX_PAGINAS);

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const request = http.getRequest<
      Request & { files?: Express.Multer.File[] }
    >();
    const response = http.getResponse<Response>();

    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.uploader(request, response, (err?: unknown) => {
        if (err) {
          rejectPromise(err);
          return;
        }
        resolvePromise();
      });
    }).catch(async (err: unknown) => {
      await cleanupUploadedFiles(request.files, HttpStatus.BAD_REQUEST);
      throw translateMulterError(err);
    });

    response.once('close', () => {
      void cleanupUploadedFiles(request.files, response.statusCode);
    });

    return next.handle();
  }
}

const examenIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.EXAMEN_UUID_INVALIDO,
);
const cuadernilloIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.CUADERNILLO_UUID_INVALIDO,
);

function translateCuadernillosError(error: unknown): never {
  if (error instanceof RecursoCuadernilloNoEncontradoError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof SolicitudCuadernilloInvalidaError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof ClaveIdempotenciaCuadernilloReutilizadaError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CLAVE_REUTILIZADA',
      error.message,
    );
  }
  if (error instanceof ReintentoCuadernilloNoDisponibleError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'REINTENTO_NO_DISPONIBLE',
      error.message,
    );
  }
  if (error instanceof ArchivoCuadernilloGrandeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof TipoArchivoCuadernilloInvalidoError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof DependenciaCuadernilloNoDisponibleError) {
    throw buildApiErrorException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

function buildCuadernilloLocation(
  paraleloId: string,
  examenId: string,
  cuadernilloId: string,
): string {
  return `/${API_PREFIX}/paralelos/${paraleloId}/examenes/${examenId}/cuadernillos/${cuadernilloId}`;
}

function mapResumenDto(item: CuadernilloResumen): CuadernilloFase1Dto {
  return {
    id: item.id,
    inscripcionId: item.inscripcionId,
    version: item.version,
    estado: item.estado,
    actualizadoEn: item.actualizadoEn,
  };
}

function mapDetalleDto(detail: CuadernilloDetalle): DetalleCuadernilloFase1Dto {
  return {
    id: detail.id,
    inscripcionId: detail.inscripcionId,
    version: detail.version,
    estado: detail.estado,
    actualizadoEn: detail.actualizadoEn,
    paginas: detail.paginas.map((p) => ({
      numero: p.numero,
      tipo: p.tipo,
    })),
    transcripcion: detail.transcripcion.map((paso) => ({
      ejercicio: paso.ejercicio,
      pagina: paso.pagina,
      paso: paso.paso,
      latex: paso.latex,
      lectura: paso.lectura,
    })),
    observaciones: detail.observaciones.map((obs) => ({
      ejercicio: obs.ejercicio,
      pagina: obs.pagina,
      paso: obs.paso,
      categoria: obs.categoria,
      detalle: obs.detalle,
    })),
    puntajeEstimado: detail.puntajeEstimado,
    puntajeMaximo: detail.puntajeMaximo,
    incidencia: detail.incidencia.map((inc) => ({
      codigo: inc.codigo,
      mensaje: inc.mensaje,
      reintentable: inc.reintentable,
    })),
    informeDisponible: detail.informeDisponible,
  };
}

@ApiTags('Cuadernillo')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller('paralelos/:id/examenes/:examenId/cuadernillos')
export class CuadernillosController implements OnApplicationShutdown {
  constructor(private readonly cuadernillosService: CuadernillosService) {}

  onApplicationShutdown(): void {
    cleanupPrivateCuadernilloTempDir();
  }

  @Get()
  @ApiOperation({
    operationId: 'listarCuadernillosFase1',
    summary: 'Listar versiones de cuadernillos recibidos',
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
    type: CuadernilloFase1Dto,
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
  listarCuadernillos(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
  ): CuadernilloFase1Dto[] {
    try {
      return this.cuadernillosService
        .listarCuadernillos(docente.id, paraleloId, examenId)
        .map(mapResumenDto);
    } catch (error) {
      translateCuadernillosError(error);
    }
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(CuadernilloUploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CargaCuadernillo })
  @ApiOperation({
    operationId: 'recibirCuadernilloFase1',
    summary: 'Guardar las páginas y aceptar su procesamiento',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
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
    description: 'Recepción durable, nueva o recuperada.',
    type: CuadernilloFase1Dto,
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
  async recibirCuadernillo(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Headers('idempotency-key') rawIdempotencyKey: string | string[] | undefined,
    @Body() body: CargaCuadernilloBodyDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CuadernilloFase1Dto> {
    try {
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

      if (!Array.isArray(files) || files.length === 0) {
        throw buildApiErrorException(
          HttpStatus.BAD_REQUEST,
          'SOLICITUD_INVALIDA',
          'Debe adjuntar al menos una pagina JPG o PNG en el campo paginas.',
        );
      }

      const cuadernillo = await this.cuadernillosService.recibirCuadernillo({
        docenteId: docente.id,
        paraleloId,
        examenId,
        idempotencyKey: rawIdempotencyKey.trim(),
        inscripcionId: body.inscripcionId,
        paginas: files.map((file) => ({
          filePath: file.path,
          declaredMimeType: file.mimetype,
        })),
      });

      res.setHeader(
        'Location',
        buildCuadernilloLocation(paraleloId, examenId, cuadernillo.id),
      );
      return mapResumenDto(cuadernillo);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      translateCuadernillosError(error);
    } finally {
      await cleanupUploadedFiles(files, res.statusCode);
    }
  }

  @Get(':cuadernilloId')
  @ApiOperation({
    operationId: 'obtenerCuadernilloFase1',
    summary: 'Consultar estado y resultados del cuadernillo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'cuadernilloId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: DetalleCuadernilloFase1Dto,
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
  obtenerCuadernillo(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Param('cuadernilloId', cuadernilloIdPipe) cuadernilloId: string,
  ): DetalleCuadernilloFase1Dto {
    try {
      return mapDetalleDto(
        this.cuadernillosService.obtenerDetalleCuadernillo(
          docente.id,
          paraleloId,
          examenId,
          cuadernilloId,
        ),
      );
    } catch (error) {
      translateCuadernillosError(error);
    }
  }

  @Get(':cuadernilloId/paginas/:numero')
  @ApiOperation({
    operationId: 'leerPaginaFase1',
    summary: 'Leer una página original autorizada',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'cuadernilloId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'numero',
    schema: { type: 'integer', minimum: 1 },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    headers: {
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
  async leerPagina(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Param('cuadernilloId', cuadernilloIdPipe) cuadernilloId: string,
    @Param('numero', PositiveIntParamPipe) numero: number | string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    try {
      const numeroPagina = typeof numero === 'number' ? numero : Number(numero);
      const download = await this.cuadernillosService.leerPagina(
        docente.id,
        paraleloId,
        examenId,
        cuadernilloId,
        numeroPagina,
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      return new StreamableFile(download.stream, {
        type: download.mimeType,
        length: download.contentLength,
      });
    } catch (error) {
      translateCuadernillosError(error);
    }
  }

  @Post(':cuadernilloId/reintentos')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'reintentarCuadernilloFase1',
    summary: 'Retomar la etapa recuperable del cuadernillo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'examenId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'cuadernilloId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiAcceptedResponse({
    description: 'Respuesta exitosa.',
    type: CuadernilloFase1Dto,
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
  reintentarCuadernillo(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('examenId', examenIdPipe) examenId: string,
    @Param('cuadernilloId', cuadernilloIdPipe) cuadernilloId: string,
    @Res({ passthrough: true }) res: Response,
  ): CuadernilloFase1Dto {
    try {
      const cuadernillo = this.cuadernillosService.reintentarCuadernillo(
        docente.id,
        paraleloId,
        examenId,
        cuadernilloId,
      );
      res.setHeader(
        'Location',
        buildCuadernilloLocation(paraleloId, examenId, cuadernillo.id),
      );
      return mapResumenDto(cuadernillo);
    } catch (error) {
      translateCuadernillosError(error);
    }
  }
}
