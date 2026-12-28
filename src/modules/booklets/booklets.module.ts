import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ReportStorageService } from '../reports/application/report-storage.service.js';
import { ReportsModule } from '../reports/reports.module.js';
import { confirmBookletReport } from '../reports/infrastructure/reports.postgres.repository.js';
import { BookletPipelineService } from './application/booklet-pipeline.service.js';
import {
  BOOKLET_COMPARATOR,
  BOOKLET_REPORT_STORAGE,
  BOOKLET_PIPELINE_REPOSITORY,
  BOOKLET_TRANSCRIBER,
} from './application/ports/booklet-pipeline.port.js';
import {
  BookletPipelinePostgresRepository,
  CONFIRM_BOOKLET_REPORT_OBJECT,
} from './infrastructure/booklet-pipeline.postgres.repository.js';
import { GeminiBookletEvaluatorAdapter } from '../verification-harness/infrastructure/gemini-booklet-evaluator.adapter.js';
import { GeminiTranscriberAdapter } from '../verification-harness/infrastructure/gemini-transcriber.adapter.js';
import { BookletsService } from './application/booklets.service.js';
import { BookletsWorkerService } from './application/booklets-worker.service.js';
import { BOOKLET_STAGE_EXECUTOR_PORT } from './application/ports/booklet-stage-executor.port.js';
import { BOOKLETS_REPOSITORY_PORT } from './application/ports/booklets-repository.port.js';
import { BookletsPostgresRepository } from './infrastructure/booklets.postgres.repository.js';
import { BookletsController } from './presentation/booklets.controller.js';

@Module({
  imports: [AuthModule, ReportsModule],
  controllers: [BookletsController],
  providers: [
    BookletsService,
    BookletsWorkerService,
    BookletPipelineService,
    { provide: BOOKLET_TRANSCRIBER, useClass: GeminiTranscriberAdapter },
    { provide: BOOKLET_COMPARATOR, useClass: GeminiBookletEvaluatorAdapter },
    {
      provide: BOOKLET_PIPELINE_REPOSITORY,
      useClass: BookletPipelinePostgresRepository,
    },
    {
      provide: BOOKLET_REPORT_STORAGE,
      useExisting: ReportStorageService,
    },
    {
      provide: CONFIRM_BOOKLET_REPORT_OBJECT,
      useValue: confirmBookletReport,
    },
    {
      provide: BOOKLETS_REPOSITORY_PORT,
      useClass: BookletsPostgresRepository,
    },
    {
      provide: BOOKLET_STAGE_EXECUTOR_PORT,
      useValue: null,
    },
  ],
  exports: [BookletsWorkerService],
})
export class BookletsModule {}
