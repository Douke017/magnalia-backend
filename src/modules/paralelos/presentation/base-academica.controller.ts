import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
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
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { diskStorage } from 'multer';
import {
  HTTP_ERROR_MESSAGES,
  SESSION_SECURITY_SCHEME_NAME,
} from '../../../common/constants/app.constants.js';
import {
  ApiErrorConCodigoDto,
  type ErrorApiCodigo,
  type ErrorFilaNominaDto,
} from '../../../common/dto/api-error-con-codigo.dto.js';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  createUuidParamPipe,
  UuidParamPipe,
} from '../../../common/pipes/uuid-param.pipe.js';
import type { AuthenticatedDocente } from '../../auth/application/types/auth.types.js';
import { DocenteActual } from '../../auth/presentation/decorators/docente-actual.decorator.js';
import { DocenteAuthGuard } from '../../auth/presentation/guards/docente-auth.guard.js';
import {
  BaseAcademicaService,
  NOMINA_MAX_FILE_BYTES,
} from '../application/base-academica.service.js';
import {
  ArchivoNominaGrandeError,
  ConflictoAcademicoError,
  NominaInvalidaError,
  RecursoAcademicoNoEncontradoError,
  SolicitudAcademicaInvalidaError,
  TipoArchivoNominaInvalidoError,
} from '../application/types/base-academica.types.js';
import {
  AltaElemento,
  AltaParalelo,
  ElementoCompetenciaDto,
  ImportacionNomina,
  InscripcionDto,
  ResultadoImportacion,
} from './dto/base-academica.dto.js';
import { ParaleloResumenDto } from './dto/paralelo-resumen.dto.js';

let privateNominaTempDir: string | null = null;

function ensurePrivateNominaTempDir(): string {
  if (privateNominaTempDir && existsSync(privateNominaTempDir)) {
    return privateNominaTempDir;
  }
  const dir = mkdtempSync(join(tmpdir(), 'magnalia-nomina-'));
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
  privateNominaTempDir = dir;
  return dir;
}

function cleanupPrivateNominaTempDir(): void {
  if (!privateNominaTempDir) {
    return;
  }
  const dir = privateNominaTempDir;
  privateNominaTempDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    SafeLogger.warn({
      operacion: 'POST /api/paralelos/:id/nomina/importaciones',
      evento: 'limpieza_temporal_fallida',
      statusCode: HttpStatus.OK,
      motivo: 'temp_dir_cleanup_failed',
    });
  }
}

function createNominaDiskStorage() {
  return diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, ensurePrivateNominaTempDir());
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
  filas?: readonly ErrorFilaNominaDto[],
): HttpException {
  const body: ApiErrorConCodigoDto = filas
    ? { statusCode, message, codigo, filas: [...filas] }
    : { statusCode, message, codigo };
  return new HttpException(body, statusCode);
}

function translateBaseAcademicaError(error: unknown): never {
  if (error instanceof RecursoAcademicoNoEncontradoError) {
    throw buildApiErrorException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof ConflictoAcademicoError) {
    throw buildApiErrorException(
      HttpStatus.CONFLICT,
      'CONFLICTO_ACADEMICO',
      error.message,
    );
  }
  if (error instanceof SolicitudAcademicaInvalidaError) {
    throw buildApiErrorException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof ArchivoNominaGrandeError) {
    throw buildApiErrorException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'ARCHIVO_GRANDE',
      error.message,
    );
  }
  if (error instanceof TipoArchivoNominaInvalidoError) {
    throw buildApiErrorException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'TIPO_ARCHIVO_INVALIDO',
      error.message,
    );
  }
  if (error instanceof NominaInvalidaError) {
    throw buildApiErrorException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'NOMINA_INVALIDA',
      error.message,
      error.filas,
    );
  }
  throw error;
}

const elementoIdPipe = createUuidParamPipe(
  HTTP_ERROR_MESSAGES.ELEMENTO_UUID_INVALIDO,
);

@ApiTags('Base académica')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@UseGuards(DocenteAuthGuard)
@Controller('paralelos')
export class BaseAcademicaController implements OnApplicationShutdown {
  constructor(private readonly baseAcademicaService: BaseAcademicaService) {}

  onApplicationShutdown(): void {
    cleanupPrivateNominaTempDir();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'crearParaleloFase1',
    summary: 'Registrar o recuperar un paralelo propio',
  })
  @ApiCreatedResponse({
    description: 'Paralelo creado o replay de un alta propia idéntica.',
    type: ParaleloResumenDto,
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
  crearParalelo(
    @DocenteActual() docente: AuthenticatedDocente,
    @Body() body: AltaParalelo,
  ): ParaleloResumenDto {
    try {
      return this.baseAcademicaService.crearORecuperarParalelo({
        docenteId: docente.id,
        materiaCodigo: body.materia.codigo,
        materiaNombre: body.materia.nombre,
        semestreId: body.semestreId.toLowerCase(),
        designacion: body.designacion,
      });
    } catch (error) {
      translateBaseAcademicaError(error);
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
    type: ElementoCompetenciaDto,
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
  listarElementos(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
  ): ElementoCompetenciaDto[] {
    try {
      return this.baseAcademicaService.listarElementos(docente.id, paraleloId);
    } catch (error) {
      translateBaseAcademicaError(error);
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
    type: ElementoCompetenciaDto,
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
    description:
      'El paralelo ya alcanzo el maximo de 4 elementos de competencia.',
    type: ApiErrorConCodigoDto,
  })
  crearElemento(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Body() body: AltaElemento,
  ): ElementoCompetenciaDto {
    try {
      return this.baseAcademicaService.crearORecuperarElemento(
        docente.id,
        paraleloId,
        body.nombre,
      );
    } catch (error) {
      translateBaseAcademicaError(error);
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
    description:
      'El elemento tiene exámenes registrados y no puede eliminarse.',
    type: ApiErrorConCodigoDto,
  })
  eliminarElemento(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @Param('elementoId', elementoIdPipe) elementoId: string,
  ): void {
    try {
      this.baseAcademicaService.eliminarElemento(
        docente.id,
        paraleloId,
        elementoId,
      );
    } catch (error) {
      translateBaseAcademicaError(error);
    }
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
    type: InscripcionDto,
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
  listarNomina(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
  ): InscripcionDto[] {
    try {
      return this.baseAcademicaService.listarNomina(docente.id, paraleloId);
    } catch (error) {
      translateBaseAcademicaError(error);
    }
  }

  @Post(':id/nomina/importaciones')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('archivo', {
      storage: createNominaDiskStorage(),
      limits: {
        fileSize: NOMINA_MAX_FILE_BYTES,
        files: 1,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: ImportacionNomina })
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
    type: ResultadoImportacion,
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
  @ApiPayloadTooLargeResponse({
    description: 'Archivo o lote supera el límite.',
    type: ApiErrorConCodigoDto,
  })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Tipo de contenido incompatible.',
    type: ApiErrorConCodigoDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Archivo de nómina válido como formato, con filas o cabecera incompatibles.',
    type: ApiErrorConCodigoDto,
  })
  async importarNomina(
    @DocenteActual() docente: AuthenticatedDocente,
    @Param('id', UuidParamPipe) paraleloId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ResultadoImportacion> {
    if (!file) {
      throw buildApiErrorException(
        HttpStatus.BAD_REQUEST,
        'SOLICITUD_INVALIDA',
        'Debe adjuntar un archivo en el campo archivo.',
      );
    }

    try {
      return await this.baseAcademicaService.importarNomina(
        docente.id,
        paraleloId,
        {
          filePath: file.path,
          mimeType: file.mimetype,
        },
      );
    } catch (error) {
      throw translateBaseAcademicaError(error);
    } finally {
      try {
        await rm(file.path, { force: true });
      } catch {
        SafeLogger.warn({
          operacion: 'POST /api/paralelos/:id/nomina/importaciones',
          evento: 'limpieza_temporal_fallida',
          statusCode: HttpStatus.OK,
          motivo: 'temp_file_cleanup_failed',
        });
      }
    }
  }
}
