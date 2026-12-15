import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ExamsService } from './application/exams.service.js';
import { EXAMS_REPOSITORY_PORT } from './application/ports/exams-repository.port.js';
import { REFERENCE_SOLVER_PORT } from './application/ports/reference-solver.port.js';
import { ReferenceWorkerService } from './application/reference-worker.service.js';
import { ExamsPostgresRepository } from './infrastructure/exams.postgres.repository.js';
import { GeminiReferenceSolverAdapter } from './infrastructure/gemini-reference-solver.adapter.js';
import { ExamEventsController } from './presentation/exam-events.controller.js';
import { ExamsController } from './presentation/exams.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ExamsController, ExamEventsController],
  providers: [
    ExamsService,
    ReferenceWorkerService,
    {
      provide: EXAMS_REPOSITORY_PORT,
      useClass: ExamsPostgresRepository,
    },
    {
      provide: REFERENCE_SOLVER_PORT,
      useClass: GeminiReferenceSolverAdapter,
    },
  ],
  exports: [ReferenceWorkerService],
})
export class ExamsModule {}
