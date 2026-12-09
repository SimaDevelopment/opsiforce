import { BadRequestException } from '@nestjs/common';

export class ScheduleFieldRefused extends BadRequestException {
  constructor(field: string, message: string) {
    super({ statusCode: 400, error: 'Bad Request', message, field });
  }
}
