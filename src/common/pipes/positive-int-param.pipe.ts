import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../constants/app.constants.js';

const POSITIVE_INT_REGEX = /^[1-9]\d*$/;

export function createPositiveIntParamPipe(
  errorMessage: string = HTTP_ERROR_MESSAGES.NUMERO_PAGINA_INVALIDO,
): PipeTransform<string | number, number> {
  return {
    transform(value: string | number): number {
      if (typeof value === 'number') {
        if (!Number.isSafeInteger(value) || value < 1) {
          throw new BadRequestException(errorMessage);
        }
        return value;
      }
      if (typeof value !== 'string' || !POSITIVE_INT_REGEX.test(value)) {
        throw new BadRequestException(errorMessage);
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new BadRequestException(errorMessage);
      }
      return parsed;
    },
  };
}

@Injectable()
export class PositiveIntParamPipe
  implements PipeTransform<string | number, number>
{
  transform(value: string | number): number {
    return createPositiveIntParamPipe().transform(value, {
      type: 'param',
    });
  }
}
