import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Body,
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  OnApplicationShutdown,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { diskStorage } from 'multer';
import type { Observable } from 'rxjs';
import {
  HTTP_ERROR_MESSAGES,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import {
  CodedApiErrorDto,
  type ApiErrorCode,
  type RosterRowErrorDto,
} from '../../../common/dto/coded-api-error.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import {
  AcademicSetupService,
  ROSTER_MAX_FILE_BYTES,
} from '../application/academic-setup.service.js';
import {
  RosterFileTooLargeError,
  AcademicConflictError,
  AcademicDependencyUnavailableError,
  InvalidRosterError,
  AcademicResourceNotFoundError,
  InvalidAcademicRequestError,
  InvalidRosterFileTypeError,
} from '../application/types/academic-setup.types.js';
import {
  CreateCompetencyItem,
  CreateSection,
  CompetencyItemDto,
  RosterUpload,
  EnrollmentDto,
  RosterImportResult,
} from './dto/academic-setup.dto.js';
import { SectionSummaryDto } from './dto/section-summary.dto.js';

let privateRosterTempDir: string | null = null;

function ensurePrivateRosterTempDir(): string {
  if (privateRosterTempDir && existsSync(privateRosterTempDir)) {
    return privateRosterTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-nomina-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateRosterTempDir = dir;
  return dir;
}

function cleanupPrivateRosterTempDir(): void {
  if (!privateRosterTempDir) {
    return;
  }
  const dir = privateRosterTempDir;
  privateRosterTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operation: 'POST /api/paralelos/:id/nomina/importaciones',
      event: 'temporary_cleanup_failed',
      statusCode: HttpStatus.OK,
      reason: 'temp_dir_cleanup_failed',
    });
  }
}

function createRosterDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateRosterTempDir());
      } catch (error) {
        cb(error as Error, '');
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `${randomUUID()}.upload`);
    },
  });
}

@Injectable()
class RosterTempCleanupInterceptor implements NestInterceptor {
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
          operation: 'POST /api/paralelos/:id/nomina/importaciones',
          event: 'temporary_cleanup_failed',
          statusCode: response.statusCode,
          reason: 'temp_file_cleanup_failed',
        });
      });
    });

    return next.handle();
  }
}

function buildApiErrorException(
  statusCode: HttpStatus,
  code: ApiErrorCode,
  message: string,
  rows?: readonly RosterRowErrorDto[],
): HttpException {
  const body: CodedApiErrorDto = rows
    ? { statusCode, message, codigo: code, filas: [...rows] }
    : { statusCode, message, codigo: code };
  return new HttpException(body, statusCode);
}

function translateAcademicSetupError(error: unknown): never {
  if (error instanceof AcademicResourceNotFoundError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof AcademicConflictError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CONFLICTO_ACADEMICO',
      error.message,
    );
  }
  if (error instanceof InvalidAcademicRequestError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof RosterFileTooLargeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof InvalidRosterFileTypeError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof InvalidRosterError) {
    throw buildApiErrorException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'NOMINA_INVALIDA',
      error.message,
      error.filas,
    );
  }
  if (error instanceof AcademicDependencyUnavailableError) {
    throw buildApiErrorException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

const itemIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.ITEM_UUID_INVALID,
);

@ApiTags('Base académica')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@ApiServiceUnavailableResponse({
  description: 'Dependencia temporalmente indisponible.',
  type: CodedApiErrorDto,
})
@UseGuards(TeacherAuthGuard)
@Controller('paralelos')
export class AcademicSetupController implements OnApplicationShutdown {
  constructor(private readonly academicSetupService: AcademicSetupService) {}

  onApplicationShutdown(): void {
    cleanupPrivateRosterTempDir();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'crearParaleloFase1',
    summary: 'Registrar o recuperar un paralelo propio',
  })
  @ApiCreatedResponse({
    description: 'Paralelo creado o replay de un alta propia idéntica.',
    type: SectionSummaryDto,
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
  async createSection(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Body() body: CreateSection,
  ): Promise<SectionSummaryDto> {
    try {
      return await this.academicSetupService.getOrCreateSection({
        teacherId: teacher.id,
        subjectCode: body.materia.codigo,
        subjectName: body.materia.nombre,
        termId: body.semestreId.toLowerCase(),
        designation: body.designacion,
      });
    } catch (error) {
      translateAcademicSetupError(error);
    }
  }

  @Get(':id/elementos')
  @ApiOperation({
    operationId: 'listarElementosFase1',
    summary: 'Listar elementos del paralelo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: CompetencyItemDto,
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
  async listItems(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<CompetencyItemDto[]> {
    try {
      return await this.academicSetupService.listItems(teacher.id, sectionId);
    } catch (error) {
      translateAcademicSetupError(error);
    }
  }

  @Post(':id/elementos')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'crearElementoFase1',
    summary: 'Registrar o recuperar un elemento del paralelo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiCreatedResponse({
    description: 'Elemento creado o replay de nombre idéntico normalizado.',
    type: CompetencyItemDto,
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
    description:
      'El paralelo ya alcanzo el maximo de 4 elementos de competencia.',
    type: CodedApiErrorDto,
  })
  async createItem(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Body() body: CreateCompetencyItem,
  ): Promise<CompetencyItemDto> {
    try {
      return await this.academicSetupService.getOrCreateCompetencyItem(
        teacher.id,
        sectionId,
        body.nombre,
      );
    } catch (error) {
      translateAcademicSetupError(error);
    }
  }

  @Delete(':id/elementos/:elementoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'eliminarElementoFase1',
    summary: 'Eliminar un elemento de competencia sin exámenes registrados',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({
    name: 'elementoId',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiNoContentResponse({
    description: 'Elemento eliminado correctamente.',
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
    description:
      'El elemento tiene enunciados registrados y no puede eliminarse.',
    type: CodedApiErrorDto,
  })
  async deleteItem(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('elementoId', itemIdPipe) itemId: string,
  ): Promise<void> {
    try {
      await this.academicSetupService.deleteItem(
        teacher.id,
        sectionId,
        itemId,
      );
    } catch (error) {
      translateAcademicSetupError(error);
    }
  }

  @Delete(':id/nomina/:inscripcionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({operationId: 'eliminarInscripcionFase1', summary: 'Quitar del paralelo una inscripción sin cuadernillos'})
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBadRequestResponse({ description: 'Solicitud inválida.', type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ description: 'Sesión ausente o vencida.', type: CodedApiErrorDto })
  @ApiNotFoundResponse({ description: 'Recurso inexistente o ajeno.', type: CodedApiErrorDto })
  @ApiParam({name: 'inscripcionId', schema: {type: 'string', format: 'uuid'}})
  @ApiNoContentResponse({description: 'Inscripción retirada. Se conserva la persona.'})
  @ApiConflictResponse({description: 'Semestre inactivo o inscripción con cuadernillos.', type: CodedApiErrorDto})
  async removeEnrollment(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('inscripcionId', UuidParamPipe) enrollmentId: string,
  ): Promise<void> {
    try {
      await this.academicSetupService.removeEnrollment(teacher.id, sectionId, enrollmentId);
    } catch(error) { translateAcademicSetupError(error); }
  }

  @Get(':id/nomina')
  @ApiOperation({
    operationId: 'listarNominaFase1',
    summary: 'Consultar inscripciones del paralelo',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: EnrollmentDto,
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
  async listRoster(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<EnrollmentDto[]> {
    try {
      return await this.academicSetupService.listRoster(teacher.id, sectionId);
    } catch (error) {
      translateAcademicSetupError(error);
    }
  }

  @Post(':id/nomina/importaciones')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('archivo', {
      storage: createRosterDiskStorage(),
      limits: {
        fileSize: ROSTER_MAX_FILE_BYTES,
        files: 1,
        fields: 0,
        fieldSize: 1024,
      },
    }),
    RosterTempCleanupInterceptor,
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: RosterUpload })
  @ApiOperation({
    operationId: 'importarNominaFase1',
    summary: 'Incorporar estudiantes desde CSV o XLSX',
  })
  @ApiParam({
    name: 'id',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({
    description: 'Respuesta exitosa.',
    type: RosterImportResult,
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
  @ApiPayloadTooLargeResponse({
    description: 'Archivo o lote supera el límite.',
    type: CodedApiErrorDto,
  })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Tipo de contenido incompatible.',
    type: CodedApiErrorDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Archivo de nómina válido como formato, con filas o cabecera incompatibles.',
    type: CodedApiErrorDto,
  })
  async importRoster(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<RosterImportResult> {
    if (!file) {
      throw buildApiErrorException(
        HttpStatus.BAD_REQUEST,
        'SOLICITUD_INVALIDA',
        'Debe adjuntar un archivo en el campo archivo.',
      );
    }

    try {
      return await this.academicSetupService.importRoster(
        teacher.id,
        sectionId,
        {
          filePath: file.path,
          mimeType: file.mimetype,
        },
      );
    } catch (error) {
      throw translateAcademicSetupError(error);
    } finally {
      try {
        await rm(file.path, { force: true });
      } catch {
        SafeLogger.warn({
          operation: 'POST /api/paralelos/:id/nomina/importaciones',
          event: 'temporary_cleanup_failed',
          statusCode: HttpStatus.OK,
          reason: 'temp_file_cleanup_failed',
        });
      }
    }
  }
}
