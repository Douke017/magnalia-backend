import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ParalelosService } from './application/paralelos.service.js';
import { PARALELOS_REPOSITORY_PORT } from './application/ports/paralelos-repository.port.js';
import { ParalelosSqliteRepository } from './infrastructure/paralelos.sqlite.repository.js';
import { ParalelosController } from './presentation/paralelos.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ParalelosController],
  providers: [
    ParalelosService,
    {
      provide: PARALELOS_REPOSITORY_PORT,
      useClass: ParalelosSqliteRepository,
    },
  ],
  exports: [ParalelosService],
})
export class ParalelosModule {}
