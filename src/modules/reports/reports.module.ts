import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ReportStorageService } from './application/report-storage.service.js';
import { ReportsService } from './application/reports.service.js';
import { REPORT_PDF_GENERATOR_PORT } from './application/ports/report-pdf-generator.port.js';
import { REPORTS_REPOSITORY_PORT } from './application/ports/reports-repository.port.js';
import { ReportsSqliteRepository } from './infrastructure/reports.sqlite.repository.js';
import { TypstCliCompilerAdapter } from './infrastructure/typst-cli-compiler.adapter.js';
import { ReportsController } from './presentation/reports.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportStorageService,
    { provide: REPORTS_REPOSITORY_PORT, useClass: ReportsSqliteRepository },
    {
      provide: REPORT_PDF_GENERATOR_PORT,
      useFactory: () =>
        new TypstCliCompilerAdapter(
          process.env['TYPST_BIN']?.trim() || 'typst',
        ),
    },
  ],
  exports: [REPORT_PDF_GENERATOR_PORT, ReportStorageService],
})
export class ReportsModule {}
