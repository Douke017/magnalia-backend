import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AcademicSetupService } from './application/academic-setup.service.js';
import {
  ACADEMIC_SETUP_REPOSITORY_PORT,
  ROSTER_PARSER_PORT,
} from './application/ports/academic-setup.port.js';
import { SECTIONS_REPOSITORY_PORT } from './application/ports/sections-repository.port.js';
import { SUBJECT_RUBRIC_REPOSITORY_PORT } from './application/ports/subject-rubric.port.js';
import { SectionsService } from './application/sections.service.js';
import { SubjectRubricService } from './application/subject-rubric.service.js';
import { AcademicSetupPostgresRepository } from './infrastructure/academic-setup.postgres.repository.js';
import { RosterFileParser } from './infrastructure/roster-file.parser.js';
import { SectionsPostgresRepository } from './infrastructure/sections.postgres.repository.js';
import { SubjectRubricPostgresRepository } from './infrastructure/subject-rubric.postgres.repository.js';
import { AcademicSetupController } from './presentation/academic-setup.controller.js';
import { SectionsController } from './presentation/sections.controller.js';
import { SubjectRubricController } from './presentation/subject-rubric.controller.js';
import { TermsController } from './presentation/terms.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [
    SectionsController,
    TermsController,
    AcademicSetupController,
    SubjectRubricController,
  ],
  providers: [
    SectionsService,
    AcademicSetupService,
    SubjectRubricService,
    {
      provide: SECTIONS_REPOSITORY_PORT,
      useClass: SectionsPostgresRepository,
    },
    {
      provide: ACADEMIC_SETUP_REPOSITORY_PORT,
      useClass: AcademicSetupPostgresRepository,
    },
    {
      provide: SUBJECT_RUBRIC_REPOSITORY_PORT,
      useClass: SubjectRubricPostgresRepository,
    },
    {
      provide: ROSTER_PARSER_PORT,
      useClass: RosterFileParser,
    },
  ],
  exports: [SectionsService, SubjectRubricService],
})
export class SectionsModule {}
