import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CuadernillosService } from './application/cuadernillos.service.js';
import { CuadernillosWorkerService } from './application/cuadernillos-worker.service.js';
import { CUADERNILLO_STAGE_EXECUTOR_PORT } from './application/ports/cuadernillo-stage-executor.port.js';
import { CUADERNILLOS_REPOSITORY_PORT } from './application/ports/cuadernillos-repository.port.js';
import { CuadernillosSqliteRepository } from './infrastructure/cuadernillos.sqlite.repository.js';
import { CuadernillosController } from './presentation/cuadernillos.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [CuadernillosController],
  providers: [
    CuadernillosService,
    CuadernillosWorkerService,
    {
      provide: CUADERNILLOS_REPOSITORY_PORT,
      useClass: CuadernillosSqliteRepository,
    },
    {
      provide: CUADERNILLO_STAGE_EXECUTOR_PORT,
      useValue: null,
    },
  ],
  exports: [CuadernillosWorkerService],
})
export class CuadernillosModule {}
