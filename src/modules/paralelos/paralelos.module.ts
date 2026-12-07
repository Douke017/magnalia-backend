import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BaseAcademicaService } from './application/base-academica.service.js';
import {
  BASE_ACADEMICA_REPOSITORY_PORT,
  NOMINA_PARSER_PORT,
} from './application/ports/base-academica.port.js';
import { ParalelosService } from './application/paralelos.service.js';
import { PARALELOS_REPOSITORY_PORT } from './application/ports/paralelos-repository.port.js';
import { BaseAcademicaSqliteRepository } from './infrastructure/base-academica.sqlite.repository.js';
import { NominaFileParser } from './infrastructure/nomina-file.parser.js';
import { ParalelosSqliteRepository } from './infrastructure/paralelos.sqlite.repository.js';
import { BaseAcademicaController } from './presentation/base-academica.controller.js';
import { ParalelosController } from './presentation/paralelos.controller.js';
import { SemestresController } from './presentation/semestres.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [
    ParalelosController,
    SemestresController,
    BaseAcademicaController,
  ],
  providers: [
    ParalelosService,
    BaseAcademicaService,
    {
      provide: PARALELOS_REPOSITORY_PORT,
      useClass: ParalelosSqliteRepository,
    },
    {
      provide: BASE_ACADEMICA_REPOSITORY_PORT,
      useClass: BaseAcademicaSqliteRepository,
    },
    {
      provide: NOMINA_PARSER_PORT,
      useClass: NominaFileParser,
    },
  ],
  exports: [ParalelosService],
})
export class ParalelosModule {}
