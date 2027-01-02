import { ReadingCorrectionDto } from './dto/reading-correction.dto.js';
import { ReadingConflictError, BookletRemovalConflictError } from '../application/types/booklets.types.js';
import { InactiveTermError } from '../../../common/processing-failure.js';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Body, Delete, Query,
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
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiHeader,
  ApiNotFoundResponse, ApiQuery, ApiNoContentResponse,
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
  CodedApiErrorDto,
  type ApiErrorCode,
} from '../../../common/dto/coded-api-error.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { PositiveIntParamPipe } from '../../../common/pipes/positive-int-param.pipe.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import {
  BOOKLET_MAX_PHOTO_BYTES,
  BOOKLET_MAX_PAGES,
} from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { BookletsService } from '../application/booklets.service.js';
import {
  BookletExamCycleClosedError,
  BookletFileTooLargeError,
  BookletIdempotencyKeyReusedError,
  type BookletDetail,
  type BookletSummary,
  BookletDependencyUnavailableError,
  BookletNotFoundError,
  BookletRetryUnavailableError,
  InvalidBookletRequestError,
  InvalidBookletFileTypeError,
} from '../application/types/booklets.types.js';
import {
  BookletUpload,
  BookletUploadBodyDto,
  Phase1BookletDto,
  Phase1BookletDetailDto,
} from './dto/booklets.dto.js';

let privateBookletTempDir: string | null = null;

function ensurePrivateBookletTempDir(): string {
  if (privateBookletTempDir && existsSync(privateBookletTempDir)) {
    return privateBookletTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-cuadernillo-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateBookletTempDir = dir;
  return dir;
}

function cleanupPrivateBookletTempDir(): void {
  if (!privateBookletTempDir) {
    return;
  }
  const dir = privateBookletTempDir;
  privateBookletTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operation: 'POST /api/paralelos/:id/examenes/:examenId/cuadernillos',
      event: 'temporary_cleanup_failed',
      statusCode: HttpStatus.OK,
      reason: 'temp_dir_cleanup_failed',
    });
  }
}

function createBookletDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateBookletTempDir());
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
  code: ApiErrorCode,
  message: string,
): HttpException {
  const body: CodedApiErrorDto = { statusCode, message, codigo: code };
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
        operation: 'POST /api/paralelos/:id/examenes/:examenId/cuadernillos',
        event: 'temporary_cleanup_failed',
        statusCode,
        reason: 'temp_file_cleanup_failed',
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
 * Run Multer on the paginas field (1–10 photos, up to 8 MiB each).
 * Map upload count and size limits to 413 ARCHIVO_GRANDE and remove all
 * temporary files on Multer or pipe errors and early request termination.
 */
@Injectable()
class BookletUploadInterceptor implements NestInterceptor {
  private readonly uploader = multer({
    storage: createBookletDiskStorage(),
    limits: {
      fileSize: BOOKLET_MAX_PHOTO_BYTES,
      files: BOOKLET_MAX_PAGES,
      fields: 2,
      fieldSize: 4096,
    },
  }).array('paginas', BOOKLET_MAX_PAGES);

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

    response.once('close', async () => {
      void cleanupUploadedFiles(request.files, response.statusCode);
    });

    return next.handle();
  }
}

const examIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.EXAM_UUID_INVALID,
);
const bookletIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.BOOKLET_UUID_INVALID,
);

function translateBookletsError(error: unknown): never {
  if (error instanceof BookletRemovalConflictError || error instanceof ReadingConflictError || error instanceof InactiveTermError) {
    throw buildApiErrorException(HttpStatus.CONFLICT, 'CONFLICTO_ACADEMICO', error.message);
  }
  if (error instanceof BookletNotFoundError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof InvalidBookletRequestError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof BookletIdempotencyKeyReusedError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CLAVE_REUTILIZADA',
      error.message,
    );
  }
  if (error instanceof BookletRetryUnavailableError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'REINTENTO_NO_DISPONIBLE',
      error.message,
    );
  }
  if (error instanceof BookletExamCycleClosedError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof BookletFileTooLargeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof InvalidBookletFileTypeError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof BookletDependencyUnavailableError) {
    throw buildApiErrorException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

function buildBookletLocation(
  sectionId: string,
  examId: string,
  bookletId: string,
): string {
  return `/${API_PREFIX}/paralelos/${sectionId}/examenes/${examId}/cuadernillos/${bookletId}`;
}

function mapSummaryDto(item: BookletSummary): Phase1BookletDto {
  return {
    id: item.id,
    ...(item.puedeEliminar !== undefined ? {puedeEliminar:item.puedeEliminar} : {}),
    inscripcionId: item.inscripcionId,
    version: item.version,
    estado: item.estado,
    actualizadoEn: item.actualizadoEn,
  };
}

function mapDetailDto(detail: BookletDetail): Phase1BookletDetailDto {
  return {
    id: detail.id,
    puedeCorregir: detail.puedeCorregir,
    inscripcionId: detail.inscripcionId,
    version: detail.version,
    estado: detail.estado,
    actualizadoEn: detail.actualizadoEn,
    paginas: detail.paginas.map((p) => ({
      numero: p.numero,
      tipo: p.tipo,
    })),
    transcripcion: detail.transcripcion.map((step) => ({
      pasoId: step.pasoId,
      // A shared heading has a label but no scoreable exercise. Reserve explicit null for review.
      ...(step.ownershipKind === 'FAMILY_SHARED' && !step.ejercicioId ? {} : { ejercicioId: step.ejercicioId }),
      corregido: step.corregido,
      ...(step.latexOriginal !== undefined ? { latexOriginal: step.latexOriginal } : {}),
      ...(step.region !== undefined ? { region: step.region } : {}),
      ejercicio: step.ejercicio,
      pagina: step.pagina,
      paso: step.paso,
      latex: step.latex,
      lectura: step.lectura,
    })),
    observaciones: detail.observaciones.map((obs) => ({
      ejercicio: obs.ejercicio,
      pagina: obs.pagina,
      paso: obs.paso,
      categoria: obs.categoria,
      detalle: obs.detalle,
    })),
    referenciaComparada: detail.comparedReference
      ? {
          referenciaVersion: detail.comparedReference.referenceVersionId,
          cuadernilloVersion: detail.comparedReference.bookletVersion,
          ejercicios: detail.comparedReference.exercises.map((exercise) => ({
            ejercicioId: exercise.ejercicioId,
            claveEjercicio: exercise.claveEjercicio,
            clavePadre: exercise.clavePadre,
            criterioResultado: exercise.criterioResultado,
            ejercicio: exercise.ejercicio,
            pasos: exercise.pasos.map(({ numero, latex }) => ({ numero, latex })),
          })),
        }
      : null,
    puntajeEstimado: detail.puntajeEstimado,
    hojasCompletas: detail.hojasCompletas,
    valoracionPorResultado: detail.valoracionPorResultado,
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
@ApiBearerAuth('sesion_docente_bearer')
@UseGuards(TeacherAuthGuard)
@Controller('paralelos/:id/examenes/:examenId/cuadernillos')
export class BookletsController implements OnApplicationShutdown {
  constructor(private readonly bookletsService: BookletsService) {}

  onApplicationShutdown(): void {
    cleanupPrivateBookletTempDir();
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
    type: Phase1BookletDto,
    isArray: true,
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
  async listBooklets(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
  ): Promise<Phase1BookletDto[]> {
    try {
      return (await this.bookletsService
        .listBooklets(teacher.id, sectionId, examId))
        .map(mapSummaryDto);
    } catch (error) {
      translateBookletsError(error);
    }
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(BookletUploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BookletUpload })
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
    type: Phase1BookletDto,
    headers: {
      Location: {
        description: 'Ruta relativa de consulta del recurso aceptado.',
        schema: { type: 'string' },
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
  @ApiPayloadTooLargeResponse({
    description: 'Archivo o lote supera el límite.',
    type: CodedApiErrorDto,
  })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Tipo de contenido incompatible.',
    type: CodedApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: CodedApiErrorDto,
  })
  async receiveBooklet(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Headers('idempotency-key') rawIdempotencyKey: string | string[] | undefined,
    @Body() body: BookletUploadBodyDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Phase1BookletDto> {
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

      const booklet = await this.bookletsService.receiveBooklet({
        teacherId: teacher.id,
        sectionId,
        examId,
        idempotencyKey: rawIdempotencyKey.trim(),
        enrollmentId: body.inscripcionId,
        completePages: body.hojasCompletas === 'true',
        pages: files.map((file) => ({
          filePath: file.path,
          declaredMimeType: file.mimetype,
        })),
      });

      res.setHeader(
        'Location',
        buildBookletLocation(sectionId, examId, booklet.id),
      );
      return mapSummaryDto(booklet);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      translateBookletsError(error);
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
    type: Phase1BookletDetailDto,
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
  async getBooklet(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Param('cuadernilloId', bookletIdPipe) bookletId: string,
  ): Promise<Phase1BookletDetailDto> {
    try {
      return mapDetailDto(
        await this.bookletsService.getBookletDetail(
          teacher.id,
          sectionId,
          examId,
          bookletId,
        ),
      );
    } catch (error) {
      translateBookletsError(error);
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
  @ApiServiceUnavailableResponse({
    description: 'Dependencia temporalmente indisponible.',
    type: CodedApiErrorDto,
  })
  async readPage(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Param('cuadernilloId', bookletIdPipe) bookletId: string,
    @Param('numero', PositiveIntParamPipe) number: number | string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    try {
      const pageNumber = typeof number === 'number' ? number : Number(number);
      const download = await this.bookletsService.readPage(
        teacher.id,
        sectionId,
        examId,
        bookletId,
        pageNumber,
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      return new StreamableFile(download.stream, {
        type: download.mimeType,
        length: download.contentLength,
      });
    } catch (error) {
      translateBookletsError(error);
    }
  }

  @Post(':cuadernilloId/correcciones')
  @ApiBody({type:ReadingCorrectionDto})
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'corregirLecturaCuadernillo',
    summary: 'Corregir una expresión o calificar un ejercicio y actualizar el PDF',
    description: 'Se requiere lectura, puntaje o ambos. Si se corrige solo la expresión de un paso vinculado a un ejercicio, se revalida selectivamente ese ejercicio conservando las demás ramas y se regenera el PDF. No se permite reasignar pasos.',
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
    type: Phase1BookletDto,
    headers: {
      Location: {
        description: 'Ruta relativa de consulta del recurso aceptado.',
        schema: { type: 'string' },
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
  async correctReading(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Param('cuadernilloId', bookletIdPipe) bookletId: string,
    @Body() change: ReadingCorrectionDto,
    @Res({passthrough:true}) res:Response,
  ):Promise<Phase1BookletDto> {
    try {
      const booklet=await this.bookletsService.correctReading(teacher.id,sectionId,examId,bookletId,change);
      res.setHeader('Location',buildBookletLocation(sectionId,examId,booklet.id));
      return mapSummaryDto(booklet);
    } catch (error) {translateBookletsError(error);}
  }

  @Delete(':cuadernilloId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({operationId: 'eliminarCuadernilloFase1', summary: 'Eliminar un cuadernillo fallido o provisional sin revisión docente'})
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBadRequestResponse({ description: 'Solicitud inválida.', type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ description: 'Sesión ausente o vencida.', type: CodedApiErrorDto })
  @ApiNotFoundResponse({ description: 'Recurso inexistente o ajeno.', type: CodedApiErrorDto })
  @ApiParam({name: 'examenId', schema:{type:'string',format:'uuid'}})
  @ApiParam({name: 'cuadernilloId', schema:{type:'string',format:'uuid'}})
  @ApiQuery({name: 'actualizadoEnBase', required: true, schema:{type:'string',format:'date-time'}})
  @ApiNoContentResponse({description:'Cuadernillo eliminado y archivos privados programados para limpieza.'})
  @ApiConflictResponse({description:'Versión desactualizada o cuadernillo protegido.',type:CodedApiErrorDto})
  async removeBooklet(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Param('cuadernilloId', bookletIdPipe) bookletId: string,
    @Query('actualizadoEnBase') updatedAt: string,
  ): Promise<void> {
    if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) {
      throw buildApiErrorException(HttpStatus.BAD_REQUEST, 'SOLICITUD_INVALIDA', 'Falta la fecha de la versión consultada.');
    }
    try {
      await this.bookletsService.removeBooklet(teacher.id,sectionId,examId,bookletId,updatedAt);
    } catch(error) { translateBookletsError(error); }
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
    type: Phase1BookletDto,
    headers: {
      Location: {
        description: 'Ruta relativa de consulta del recurso aceptado.',
        schema: { type: 'string' },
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
  async retryBooklet(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Param('cuadernilloId', bookletIdPipe) bookletId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Phase1BookletDto> {
    try {
      const booklet = await this.bookletsService.retryBooklet(
        teacher.id,
        sectionId,
        examId,
        bookletId,
      );
      res.setHeader(
        'Location',
        buildBookletLocation(sectionId, examId, booklet.id),
      );
      return mapSummaryDto(booklet);
    } catch (error) {
      translateBookletsError(error);
    }
  }
}
