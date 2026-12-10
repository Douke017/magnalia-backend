import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AcademicSetupService } from './application/academic-setup.service.js';
import {
  ACADEMIC_SETUP_REPOSITORY_PORT,
  ROSTER_PARSER_PORT,
} from './application/ports/academic-setup.port.js';
import { SectionsService } from './application/sections.service.js';
import { SECTIONS_REPOSITORY_PORT } from './application/ports/sections-repository.port.js';
import { AcademicSetupSqliteRepository } from './infrastructure/academic-setup.sqlite.repository.js';
import { RosterFileParser } from './infrastructure/roster-file.parser.js';
import { SectionsSqliteRepository } from './infrastructure/sections.sqlite.repository.js';
import { AcademicSetupController } from './presentation/academic-setup.controller.js';
import { SectionsController } from './presentation/sections.controller.js';
import { TermsController } from './presentation/terms.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [
    SectionsController,
    TermsController,
    AcademicSetupController,
  ],
  providers: [
    SectionsService,
    AcademicSetupService,
    {
      provide: SECTIONS_REPOSITORY_PORT,
      useClass: SectionsSqliteRepository,
    },
    {
      provide: ACADEMIC_SETUP_REPOSITORY_PORT,
      useClass: AcademicSetupSqliteRepository,
    },
    {
      provide: ROSTER_PARSER_PORT,
      useClass: RosterFileParser,
    },
  ],
  exports: [SectionsService],
})
export class SectionsModule {}
