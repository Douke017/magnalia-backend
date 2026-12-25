import { Module } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../config/app.config.js';
import { AuthModule } from '../auth/auth.module.js';
import { ReportStorageService } from './application/report-storage.service.js';
import { ReportsService } from './application/reports.service.js';
import { REPORT_PDF_GENERATOR_PORT } from './application/ports/report-pdf-generator.port.js';
import { REPORTS_REPOSITORY_PORT } from './application/ports/reports-repository.port.js';
import { ReportsPostgresRepository } from './infrastructure/reports.postgres.repository.js';
import { TypstCliCompilerAdapter } from './infrastructure/typst-cli-compiler.adapter.js';
import { ReportsController } from './presentation/reports.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportStorageService,
    { provide: REPORTS_REPOSITORY_PORT, useClass: ReportsPostgresRepository },
    {
      provide: REPORT_PDF_GENERATOR_PORT,
      inject: [APP_CONFIG_KEY],
      useFactory: (config: AppConfig) =>
        new TypstCliCompilerAdapter(config.typstBin),
    },
  ],
  exports: [REPORT_PDF_GENERATOR_PORT, ReportStorageService],
})
export class ReportsModule {}
