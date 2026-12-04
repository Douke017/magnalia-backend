import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { HTTP_ERROR_MESSAGES } from '../constants/app.constants.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
      throw new BadRequestException(HTTP_ERROR_MESSAGES.UUID_INVALIDO);
    }
    return value.toLowerCase();
  }
}
