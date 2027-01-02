import { InactiveTermError } from '../../../common/processing-failure.js';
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
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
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
  CodedApiErrorDto,
  type ApiErrorCode,
} from '../../../common/dto/coded-api-error.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import { STATEMENT_MAX_FILE_BYTES } from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { ExamsService } from '../application/exams.service.js';
import {
  StatementFileTooLargeError,
  IdempotencyKeyReusedError,
  ExamDependencyUnavailableError,
  type ExamDetail,
  type ExamSummary,
  ExamNotFoundError,
  RetryUnavailableError,
  InvalidExamRequestError,
  InvalidStatementFileTypeError,
} from '../application/types/exams.types.js';
import {
  StatementUpload,
  StatementUploadBodyDto,
  Phase1ExamDetailDto,
  Phase1ExamDto,
  WeightImpactPreviewDto,
} from './dto/exams.dto.js';

import {
  parseReferenceConfirmation,
  ReferenceConfirmationDto,
  ReferenceConfirmationConflictDto,
  ReferenceValidationErrorDto,
} from './dto/reference-confirmation.dto.js';

let privateStatementTempDir: string | null = null;

function ensurePrivateStatementTempDir(): string {
  if (privateStatementTempDir && existsSync(privateStatementTempDir)) {
    return privateStatementTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-enunciado-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateStatementTempDir = dir;
  return dir;
}

function cleanupPrivateStatementTempDir(): void {
  if (!privateStatementTempDir) {
    return;
  }
  const dir = privateStatementTempDir;
  privateStatementTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operation: 'POST /api/paralelos/:id/examenes',
      event: 'temporary_cleanup_failed',
      statusCode: HttpStatus.OK,
      reason: 'temp_dir_cleanup_failed',
    });
  }
}

function createStatementDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateStatementTempDir());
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
 * Remove the Multer temporary upload even if a validation pipe
 * rejects the request before the controller is reached.
 * The same cleanup covers UuidParamPipe and ValidationPipe failures.
 */
@Injectable()
class StatementTempCleanupInterceptor implements NestInterceptor {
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
          operation: 'POST /api/paralelos/:id/examenes',
          event: 'temporary_cleanup_failed',
          statusCode: response.statusCode,
          reason: 'temp_file_cleanup_failed',
        });
      });
    });

    return next.handle();
  }
}

const examIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.EXAM_UUID_INVALID,
);

function buildApiErrorException(
  statusCode: HttpStatus,
  code: ApiErrorCode,
  message: string,
): HttpException {
  const body: CodedApiErrorDto = { statusCode, message, codigo: code };
  return new HttpException(body, statusCode);
}

function translateExamsError(error: unknown): never {
  if (error instanceof InactiveTermError) {
    throw buildApiErrorException(HttpStatus.CONFLICT, 'CONFLICTO_ACADEMICO', error.message);
  }
  if (error instanceof ExamNotFoundError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof InvalidExamRequestError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof IdempotencyKeyReusedError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CLAVE_REUTILIZADA',
      error.message,
    );
  }
  if (error instanceof RetryUnavailableError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'REINTENTO_NO_DISPONIBLE',
      error.message,
    );
  }
  if (error instanceof StatementFileTooLargeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof InvalidStatementFileTypeError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof ExamDependencyUnavailableError) {
    throw buildApiErrorException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

function buildExamLocation(sectionId: string, examId: string): string {
  return `/${API_PREFIX}/paralelos/${sectionId}/examenes/${examId}`;
}

function mapSummaryDto(item: ExamSummary): Phase1ExamDto {
  return {
    id: item.id,
    elementoId: item.elementoId,
    titulo: item.titulo,
    puntajeMaximo: item.puntajeMaximo,
    estadoReferencia: item.estadoReferencia,
    ...(item.estadoCiclo ? { estadoCiclo: item.estadoCiclo } : {}),
    actualizadoEn: item.actualizadoEn,
  };
}

function mapDetailDto(detail: ExamDetail): Phase1ExamDetailDto {
  return {
    id: detail.id,
    elementoId: detail.elementoId,
    titulo: detail.titulo,
    puntajeMaximo: detail.puntajeMaximo,
    estadoReferencia: detail.estadoReferencia,
    ...(detail.estadoCiclo ? { estadoCiclo: detail.estadoCiclo } : {}),
    actualizadoEn: detail.actualizadoEn,
    referenciaVersion: detail.referenciaVersion,
    referencia: detail.referencia.map((exercise) => ({
      ejercicio: exercise.ejercicio,
      ...(exercise.enunciado ? { enunciado: exercise.enunciado } : {}),
      ejercicioId: exercise.ejercicioId,
      claveEjercicio: exercise.claveEjercicio,
      clavePadre: exercise.clavePadre,
      criterioResultado: exercise.criterioResultado,
      pasos: exercise.pasos.map((step) => ({
        numero: step.numero,
        latex: step.latex,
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
@ApiBearerAuth('sesion_docente_bearer')
@UseGuards(TeacherAuthGuard)
@Controller('paralelos/:id/examenes')
export class ExamsController implements OnApplicationShutdown {
  constructor(private readonly examsService: ExamsService) {}

  @Post(':examenId/referencia/confirmaciones')
  @ApiOperation({ operationId: 'confirmarReferenciaFase1', summary: 'Confirmar una edición de la referencia del examen' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'examenId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: { type: 'string', format: 'uuid' },
    description: 'Repita esta clave y el mismo contenido si se pierde la respuesta. Alcance por docente y examen.' })
  @ApiBody({ type: ReferenceConfirmationDto })
  @ApiCreatedResponse({ type: Phase1ExamDetailDto, headers: {
    Location: { description: 'Ubicación del detalle vigente.', schema: { type: 'string' } },
  } })
  @ApiBadRequestResponse({ type: ReferenceValidationErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  @ApiPayloadTooLargeResponse({ type: CodedApiErrorDto })
  @ApiConflictResponse({ type: ReferenceConfirmationConflictDto })
  @ApiServiceUnavailableResponse({ type: CodedApiErrorDto })
  async confirmReference(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', UuidParamPipe) examId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() value: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Phase1ExamDetailDto> {
    if (!isValidUuid(key)) {
      throw buildApiErrorException(
        400, 'SOLICITUD_INVALIDA', 'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }
    const body = parseReferenceConfirmation(value);
    try {
      const result = await this.examsService.confirmReference({
        teacherId: teacher.id, sectionId, examId, key: key.toLowerCase(),
        exerciseId: body.ejercicioId, baseVersionId: body.referenciaVersionBase, steps: body.pasos,
        criterion: body.criterioResultado,
      });
      switch (result.kind) {
        case 'confirmed':
          response.setHeader('Location', buildExamLocation(sectionId, examId));
          return mapDetailDto(result.exam);
        case 'missing':
          throw new ExamNotFoundError();
        case 'grouping_exercise':
          throw buildApiErrorException(400, 'SOLICITUD_INVALIDA',
            'Confirme el criterio en los incisos. El ejercicio que los agrupa no admite un criterio de puntaje.');
        case 'key_reused':
          throw new IdempotencyKeyReusedError();
        case 'report_pending':
          throw new HttpException({
            codigo: 'REFERENCIA_NO_DISPONIBLE',
            message: 'Hay un informe pendiente de este enunciado. Espera a que termine o reintenta el informe antes de guardar.',
          }, 409);
        case 'unavailable':
          throw new HttpException({
            codigo: 'REFERENCIA_NO_DISPONIBLE', message: 'El enunciado aún no tiene un solucionario vigente.',
          }, 409);
        case 'stale':
          throw new HttpException({
            codigo: 'REFERENCIA_VERSION_OBSOLETA',
            message: 'La referencia cambió. Consulte la versión vigente antes de confirmar.',
            referenciaVersion: result.versionId,
          }, 409);
      }
    } catch (error) {
      translateExamsError(error);
    }
  }

  onApplicationShutdown(): void {
    cleanupPrivateStatementTempDir();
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
    type: Phase1ExamDto,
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
  async listExams(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<Phase1ExamDto[]> {
    try {
      return (await this.examsService
        .listExams(teacher.id, sectionId))
        .map(mapSummaryDto);
    } catch (error) {
      translateExamsError(error);
    }
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(
    FileInterceptor('archivo', {
      storage: createStatementDiskStorage(),
      limits: {
        fileSize: STATEMENT_MAX_FILE_BYTES,
        files: 1,
        fields: 3,
        fieldSize: 4096,
      },
    }),
    StatementTempCleanupInterceptor,
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: StatementUpload })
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
    type: Phase1ExamDto,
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
  async registerExam(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Headers('idempotency-key') rawIdempotencyKey: string | string[] | undefined,
    @Body() body: StatementUploadBodyDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Phase1ExamDto> {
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
      const exam = await this.examsService.registerExam({
        teacherId: teacher.id,
        sectionId,
        idempotencyKey: rawIdempotencyKey.trim(),
        itemId: body.elementoId,
        title: body.titulo,
        maximumScore: body.puntajeMaximo ?? null,
        filePath: file.path,
        declaredMimeType: file.mimetype,
      });

      res.setHeader('Location', buildExamLocation(sectionId, exam.id));
      return mapSummaryDto(exam);
    } catch (error) {
      translateExamsError(error);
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
    type: Phase1ExamDetailDto,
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
  async getExam(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
  ): Promise<Phase1ExamDetailDto> {
    try {
      return mapDetailDto(
        await this.examsService.getExamDetail(
          teacher.id,
          sectionId,
          examId,
        ),
      );
    } catch (error) {
      translateExamsError(error);
    }
  }

  @Get(':examenId/impacto-ponderacion')
  @ApiOperation({
    operationId: 'previsualizarImpactoPonderacionFase1',
    summary:
      'Previsualizar el impacto aislado sobre el examen elegido ante un cambio de ponderación o solución',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'examenId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ type: WeightImpactPreviewDto })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  @ApiServiceUnavailableResponse({ type: CodedApiErrorDto })
  async previewWeightImpact(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
  ): Promise<WeightImpactPreviewDto> {
    try {
      const preview = await this.examsService.previewWeightImpact(
        teacher.id,
        sectionId,
        examId,
      );
      return {
        ...preview,
        afectados: [...preview.afectados],
        excluidosCerrados: [...preview.excluidosCerrados],
      };
    } catch (error) {
      translateExamsError(error);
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
  async downloadStatement(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    try {
      const download = await this.examsService.downloadStatement(
        teacher.id,
        sectionId,
        examId,
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      return new StreamableFile(download.stream, {
        type: download.mimeType,
        disposition: `inline; filename="${download.safeFileName}"`,
        length: download.contentLength,
      });
    } catch (error) {
      translateExamsError(error);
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
    type: Phase1ExamDto,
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
  async retryReference(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', examIdPipe) examId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Phase1ExamDto> {
    try {
      const exam = await this.examsService.retryReference(
        teacher.id,
        sectionId,
        examId,
      );
      res.setHeader('Location', buildExamLocation(sectionId, exam.id));
      return mapSummaryDto(exam);
    } catch (error) {
      translateExamsError(error);
    }
  }
}
