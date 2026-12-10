import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../../../../common/constants/app.constants.js';
import type { AuthenticatedTeacher } from '../../application/types/auth.types.js';
import type { TeacherRequest } from '../guards/teacher-auth.guard.js';

export const CurrentTeacher = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedTeacher => {
    const request = ctx.switchToHttp().getRequest<TeacherRequest>();
    if (!request.currentTeacher) {
      throw new UnauthorizedException(HTTP_ERROR_MESSAGES.SESION_REQUERIDA);
    }
    return request.currentTeacher;
  },
);
