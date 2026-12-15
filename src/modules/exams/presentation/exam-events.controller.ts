import {
  Controller, Get, HttpException, Inject, Param, Res, UseGuards,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiCookieAuth, ApiExtraModels, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiSchema,
  ApiTags, ApiUnauthorizedResponse, getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import { CodedApiErrorDto } from '../../../common/dto/coded-api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import { AuthService } from '../../auth/application/auth.service.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { EXAMS_REPOSITORY_PORT, type ExamsRepositoryPort } from '../application/ports/exams-repository.port.js';

@ApiSchema({ name: 'EventoReferenciaExamen' })
class ReferenceEventDto {
  @ApiProperty({ enum: ['referencia'] })
  tipo: 'referencia';

  @ApiProperty({ type: String, format: 'uuid' })
  examenId: string;

  @ApiProperty({ enum: ['estado', 'version'] })
  cambio: 'estado' | 'version';
}

@ApiSchema({ name: 'EventoCuadernilloExamen' })
class BookletEventDto {
  @ApiProperty({ enum: ['cuadernillo'] })
  tipo: 'cuadernillo';

  @ApiProperty({ type: String, format: 'uuid' })
  examenId: string;

  @ApiProperty({ type: String, format: 'uuid' })
  cuadernilloId: string;

  @ApiProperty({ enum: ['recepcion', 'avance', 'estado', 'informe'] })
  cambio: 'recepcion' | 'avance' | 'estado' | 'informe';
}

const eventStreamSchema = {
  type: 'string',
  'x-event-data': { oneOf: [
    { $ref: getSchemaPath(ReferenceEventDto) }, { $ref: getSchemaPath(BookletEventDto) },
  ] },
};
const POLL_MS = 1_000;
const HEARTBEAT_MS = 15_000;

@ApiTags('Examenes')
@ApiCookieAuth(SESSION_SECURITY_SCHEME_NAME)
@ApiBearerAuth('sesion_docente_bearer')
@ApiExtraModels(ReferenceEventDto, BookletEventDto)
@UseGuards(TeacherAuthGuard)
@Controller('paralelos/:id/examenes/:examenId/eventos')
export class ExamEventsController implements OnModuleDestroy {
  private readonly connections = new Set<() => void>();

  constructor(
    @Inject(EXAMS_REPOSITORY_PORT) private readonly exams: ExamsRepositoryPort,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'seguirExamenFase1',
    summary: 'Seguir cambios de referencia y cuadernillos del examen',
    description: 'Mensajes SSE de tipo message. Consulte el detalle al abrir o reconectar y cuando llegue un cambio. La conexión no repite eventos anteriores.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'examenId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({
    description: 'Flujo privado autenticado por cookie HttpOnly o cabecera Authorization Bearer (sin credenciales en URL).',
    content: {
      'text/event-stream': { schema: eventStreamSchema, example: 'data: {"tipo":"referencia","examenId":"11111111-1111-4111-8111-111111111111","cambio":"version"}\n\n' },
    },
  })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  async watch(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', UuidParamPipe) examId: string,
    @Res() response: Response,
  ): Promise<void> {
    if (!(await this.exams.isExamOwner(teacher.id, sectionId, examId))) {
      throw new HttpException({
        codigo: 'RECURSO_NO_ENCONTRADO', message: 'Recurso no encontrado.',
      }, 404);
    }

    let cursor = await this.exams.getExamEventCursor(examId);
    let lastWrite = Date.now();
    response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });

    const close = () => {
      clearInterval(timer);
      this.connections.delete(close);
      if (!response.destroyed && !response.writableEnded) response.end();
    };
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        if (!(await this.auth.isSessionActive(teacher)) || !(await this.exams.isExamOwner(teacher.id, sectionId, examId))) {
          close();
          return;
        }
        const rows = await this.exams.listExamEvents(examId, cursor);
        if (response.destroyed || response.writableEnded) return;
        for (const row of rows) {
          cursor = row.id;
          if (!response.write(`data: ${JSON.stringify(row.event)}\n\n`)) {
            close();
            return;
          }
          lastWrite = Date.now();
        }
        if (Date.now() - lastWrite >= HEARTBEAT_MS) {
          if (!response.write(': heartbeat\n\n')) close();
          lastWrite = Date.now();
        }
      } catch {
        // Once streaming has started, reconnecting and reconciling by GET is the recovery path.
        close();
      } finally {
        polling = false;
      }
    }, POLL_MS);
    this.connections.add(close);
    response.once('close', close);
    response.flushHeaders();
    if (!response.write(': connected\n\n')) close();
  }

  onModuleDestroy(): void {
    for (const close of this.connections) close();
  }
}
