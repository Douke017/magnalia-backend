import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import {
  CodedApiErrorDto,
  type ApiErrorCode,
} from '../../../common/dto/coded-api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { rubricImpactHash } from '../application/rubric-impact.js';
import { SubjectRubricService } from '../application/subject-rubric.service.js';
import {
  AcademicDependencyUnavailableError,
  AcademicResourceNotFoundError,
  InvalidAcademicRequestError,
} from '../application/types/academic-setup.types.js';
import {
  RubricIdempotencyKeyReusedError,
  StaleRubricVersionError,
  StaleRubricImpactError,
} from '../application/types/subject-rubric.types.js';
import {
  RubricImpactPreviewDto,
  SavedSubjectRubricDto,
  SaveSubjectRubricDto,
  SubjectRubricConflictDto,
  SubjectRubricDto,
} from './dto/subject-rubric.dto.js';

function buildCodedException(
  statusCode: HttpStatus,
  code: ApiErrorCode,
  message: string,
): HttpException {
  const body: CodedApiErrorDto = { statusCode, message, codigo: code };
  return new HttpException(body, statusCode);
}

function translateSubjectRubricError(error: unknown): never {
  if (error instanceof AcademicResourceNotFoundError) {
    throw buildCodedException(
      HttpStatus.NOT_FOUND,
      'RECURSO_NO_ENCONTRADO',
      error.message,
    );
  }
  if (error instanceof InvalidAcademicRequestError) {
    throw buildCodedException(
      HttpStatus.BAD_REQUEST,
      'SOLICITUD_INVALIDA',
      error.message,
    );
  }
  if (error instanceof RubricIdempotencyKeyReusedError) {
    const conflict: SubjectRubricConflictDto = {
      statusCode: HttpStatus.CONFLICT,
      codigo: 'CLAVE_REUTILIZADA',
      message: error.message,
    };
    throw new HttpException(conflict, HttpStatus.CONFLICT);
  }
  if (error instanceof StaleRubricImpactError) {
    const conflict: SubjectRubricConflictDto = {
      statusCode: HttpStatus.CONFLICT,
      codigo: 'RUBRICA_IMPACTO_OBSOLETO',
      message: error.message,
    };
    throw new HttpException(conflict, HttpStatus.CONFLICT);
  }
  if (error instanceof StaleRubricVersionError) {
    const conflict: SubjectRubricConflictDto = {
      statusCode: HttpStatus.CONFLICT,
      codigo: 'RUBRICA_VERSION_OBSOLETA',
      message: error.message,
      rubricaHashActual: error.rubricaHashActual,
    };
    throw new HttpException(conflict, HttpStatus.CONFLICT);
  }
  if (error instanceof AcademicDependencyUnavailableError) {
    throw buildCodedException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'DEPENDENCIA_NO_DISPONIBLE',
      error.message,
    );
  }
  throw error;
}

@ApiTags('Rúbrica de asignatura')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@ApiServiceUnavailableResponse({
  description: 'Dependencia temporalmente indisponible.',
  type: CodedApiErrorDto,
})
@UseGuards(TeacherAuthGuard)
@Controller('paralelos/:id/rubrica')
export class SubjectRubricController {
  constructor(private readonly subjectRubricService: SubjectRubricService) {}

  @Get()
  @ApiOperation({
    operationId: 'obtenerRubricaAsignaturaFase1',
    summary: 'Consultar la rúbrica compartida por docente y asignatura',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ type: SubjectRubricDto })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  async getRubric(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<SubjectRubricDto> {
    try {
      const rubric = await this.subjectRubricService.getRubric(
        teacher.id,
        sectionId,
      );
      return {
        ...rubric,
        criterios: [...rubric.criterios],
      };
    } catch (error) {
      translateSubjectRubricError(error);
    }
  }

  @Get('historial')
  @ApiOperation({
    operationId: 'listarVersionesRubricaFase1',
    summary: 'Consultar versiones confirmadas anteriores de la rúbrica de la asignatura',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ type: SubjectRubricDto, isArray: true })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  async previousVersions(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<SubjectRubricDto[]> {
    try {
      const versions = await this.subjectRubricService.previousVersions(teacher.id, sectionId);
      return versions.map((version) => ({ ...version, criterios: [...version.criterios] }));
    } catch (error) {
      translateSubjectRubricError(error);
    }
  }

  @Get('impacto')
  @ApiOperation({
    operationId: 'previsualizarImpactoRubricaFase1',
    summary:
      'Previsualizar exámenes abiertos o reabiertos del semestre vigente afectados por un cambio de rúbrica',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ type: RubricImpactPreviewDto })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  async previewImpact(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
  ): Promise<RubricImpactPreviewDto> {
    try {
      const preview = await this.subjectRubricService.previewImpact(
        teacher.id,
        sectionId,
      );
      return {
        ...preview,
        impactoHash: rubricImpactHash(preview),
        afectados: [...preview.afectados],
        excluidosCerrados: [...preview.excluidosCerrados],
      };
    } catch (error) {
      translateSubjectRubricError(error);
    }
  }

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'guardarRubricaAsignaturaFase1',
    summary:
      'Confirmar y guardar en Cloudflare R2 (.yaml) la rúbrica compartida de la asignatura',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    schema: { type: 'string', format: 'uuid' },
    description: 'UUID reutilizado en reintentos del mismo guardado de rúbrica.',
  })
  @ApiBody({ type: SaveSubjectRubricDto })
  @ApiOkResponse({ type: SavedSubjectRubricDto })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  @ApiConflictResponse({ type: SubjectRubricConflictDto })
  async saveRubric(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Headers('idempotency-key') rawKey: string | string[] | undefined,
    @Body() body: SaveSubjectRubricDto,
  ): Promise<SavedSubjectRubricDto> {
    if (typeof rawKey !== 'string' || !isValidUuid(rawKey.trim())) {
      throw buildCodedException(
        HttpStatus.BAD_REQUEST,
        'SOLICITUD_INVALIDA',
        'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }

    try {
      const saved = await this.subjectRubricService.saveRubric({
        teacherId: teacher.id,
        sectionId,
        idempotencyKey: rawKey.trim(),
        baseHash: body.rubricaHashBase,
        impactHash: body.impactoHashBase,
        criteria: body.criterios,
      });
      return {
        rubrica: {
          ...saved.rubrica,
          criterios: [...saved.rubrica.criterios],
        },
        impacto: {
          ...saved.impacto,
          impactoHash: rubricImpactHash(saved.impacto),
          afectados: [...saved.impacto.afectados],
          excluidosCerrados: [...saved.impacto.excluidosCerrados],
        },
      };
    } catch (error) {
      translateSubjectRubricError(error);
    }
  }
}
