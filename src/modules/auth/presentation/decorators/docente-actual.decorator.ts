import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../../../../common/constants/app.constants.js';
import type { AuthenticatedDocente } from '../../application/types/auth.types.js';
import type { RequestConDocente } from '../guards/docente-auth.guard.js';

export const DocenteActual = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedDocente => {
    const request = ctx.switchToHttp().getRequest<RequestConDocente>();
    if (!request.docenteActual) {
      throw new UnauthorizedException(HTTP_ERROR_MESSAGES.SESION_REQUERIDA);
    }
    return request.docenteActual;
  },
);
