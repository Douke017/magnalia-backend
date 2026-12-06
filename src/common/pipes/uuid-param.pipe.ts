import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../constants/app.constants.js';
import { isValidUuid } from '../validation/uuid.js';

@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isValidUuid(value)) {
      throw new BadRequestException(HTTP_ERROR_MESSAGES.UUID_INVALIDO);
    }
    return value.toLowerCase();
  }
}
