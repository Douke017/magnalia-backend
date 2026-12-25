import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Res,
  UseGuards,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiExtraModels,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiSchema,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { SESSION_SECURITY_SCHEME_NAME } from '../../../common/constants/app.constants.js';
import { CodedApiErrorDto } from '../../../common/dto/coded-api-error.dto.js';
import { UuidParamPipe } from '../../../common/pipes/uuid-param.pipe.js';
import { isDatabaseTemporarilyUnavailable } from '../../../database/database.service.js';
import { AuthService } from '../../auth/application/auth.service.js';
import type { AuthenticatedTeacher } from '../../auth/application/types/auth.types.js';
import { CurrentTeacher } from '../../auth/presentation/decorators/current-teacher.decorator.js';
import { TeacherAuthGuard } from '../../auth/presentation/guards/teacher-auth.guard.js';
import { ExamsService } from '../application/exams.service.js';
import type { ExamEvent } from '../application/ports/exams-repository.port.js';
import { ExamNotFoundError } from '../application/types/exams.types.js';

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
  'x-event-data': {
    oneOf: [
      { $ref: getSchemaPath(ReferenceEventDto) },
      { $ref: getSchemaPath(BookletEventDto) },
    ],
  },
};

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
    private readonly examsService: ExamsService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'seguirExamenFase1',
    summary: 'Seguir cambios de referencia y cuadernillos del examen',
    description:
      'Mensajes SSE de tipo message. Consulte el detalle al abrir o reconectar y cuando llegue un cambio. La conexión no repite eventos anteriores.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'examenId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({
    description:
      'Flujo privado autenticado por cookie HttpOnly o cabecera Authorization Bearer (sin credenciales en URL).',
    content: {
      'text/event-stream': {
        schema: eventStreamSchema,
        example:
          'data: {"tipo":"referencia","examenId":"11111111-1111-4111-8111-111111111111","cambio":"version"}\n\n',
      },
    },
  })
  @ApiBadRequestResponse({ type: CodedApiErrorDto })
  @ApiUnauthorizedResponse({ type: CodedApiErrorDto })
  @ApiNotFoundResponse({ type: CodedApiErrorDto })
  @ApiServiceUnavailableResponse({ type: CodedApiErrorDto })
  async watch(
    @CurrentTeacher() teacher: AuthenticatedTeacher,
    @Param('id', UuidParamPipe) sectionId: string,
    @Param('examenId', UuidParamPipe) examId: string,
    @Res() response: Response,
  ): Promise<void> {
    let closed = false;
    let lastWrite = Date.now();
    let unsubscribe: (() => void) | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let deliveryChain: Promise<void> = Promise.resolve();

    const close = () => {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (unsubscribe) {
        const stop = unsubscribe;
        unsubscribe = null;
        stop();
      }
      this.connections.delete(close);
      if (!response.destroyed && !response.writableEnded) {
        response.end();
      }
    };

    const enqueueWrite = (event: ExamEvent) => {
      if (closed) return;
      deliveryChain = deliveryChain
        .then(async () => {
          if (closed || response.destroyed || response.writableEnded) {
            return;
          }
          const active =
            (await this.auth.isSessionActive(teacher)) &&
            (await this.examsService.isExamOwner(teacher.id, sectionId, examId));
          if (!active || closed || response.destroyed || response.writableEnded) {
            close();
            return;
          }
          if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) {
            close();
            return;
          }
          lastWrite = Date.now();
        })
        .catch(() => {
          close();
        });
    };

    try {
      unsubscribe = await this.examsService.subscribeExamEvents(
        teacher.id,
        sectionId,
        examId,
        enqueueWrite,
        close,
      );
    } catch (error) {
      if (error instanceof ExamNotFoundError) {
        throw new HttpException(
          {
            statusCode: HttpStatus.NOT_FOUND,
            codigo: 'RECURSO_NO_ENCONTRADO',
            message: 'Recurso no encontrado.',
          },
          HttpStatus.NOT_FOUND,
        );
      }
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new HttpException(
          {
            statusCode: HttpStatus.SERVICE_UNAVAILABLE,
            codigo: 'DEPENDENCIA_NO_DISPONIBLE',
            message:
              'La base de datos esta temporalmente ocupada. Intente nuevamente.',
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }

    response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });

    heartbeatTimer = setInterval(() => {
      if (closed) return;
      deliveryChain = deliveryChain
        .then(async () => {
          if (closed || response.destroyed || response.writableEnded) {
            return;
          }
          const active =
            (await this.auth.isSessionActive(teacher)) &&
            (await this.examsService.isExamOwner(teacher.id, sectionId, examId));
          if (!active) {
            close();
            return;
          }
          if (Date.now() - lastWrite >= HEARTBEAT_MS) {
            if (!response.write(': heartbeat\n\n')) {
              close();
              return;
            }
            lastWrite = Date.now();
          }
        })
        .catch(() => {
          close();
        });
    }, HEARTBEAT_MS);

    this.connections.add(close);
    response.once('close', close);
    response.flushHeaders();
    if (!response.write(': connected\n\n')) {
      close();
    }
  }

  onModuleDestroy(): void {
    for (const close of this.connections) {
      close();
    }
  }
}
