import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ExamenesService } from './application/examenes.service.js';
import { EXAMENES_REPOSITORY_PORT } from './application/ports/examenes-repository.port.js';
import { REFERENCIA_SOLVER_PORT } from './application/ports/referencia-solver.port.js';
import { ReferenciaWorkerService } from './application/referencia-worker.service.js';
import { ExamenesSqliteRepository } from './infrastructure/examenes.sqlite.repository.js';
import { GeminiReferenciaSolverAdapter } from './infrastructure/gemini-referencia-solver.adapter.js';
import { ExamenesController } from './presentation/examenes.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ExamenesController],
  providers: [
    ExamenesService,
    ReferenciaWorkerService,
    {
      provide: EXAMENES_REPOSITORY_PORT,
      useClass: ExamenesSqliteRepository,
    },
    {
      provide: REFERENCIA_SOLVER_PORT,
      useClass: GeminiReferenciaSolverAdapter,
    },
  ],
  exports: [ReferenciaWorkerService],
})
export class ExamenesModule {}
