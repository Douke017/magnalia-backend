import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../constants/app.constants.js';
import { isValidUuid } from '../validation/uuid.js';

export function createUuidParamPipe(
  errorMessage: string = HTTP_ERROR_MESSAGES.UUID_INVALIDO,
): PipeTransform<string, string> {
  return {
    transform(value: string): string {
      if (!isValidUuid(value)) {
        throw new BadRequestException(errorMessage);
      }
      return value.toLowerCase();
    },
  };
}

@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isValidUuid(value)) {
      throw new BadRequestException(HTTP_ERROR_MESSAGES.UUID_INVALIDO);
    }
    return value.toLowerCase();
  }
}
