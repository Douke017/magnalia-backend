import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InformeStorageService } from '../informes/application/informe-storage.service.js';
import { InformesModule } from '../informes/informes.module.js';
import { confirmarInformeCuadernillo } from '../informes/infrastructure/informes.sqlite.repository.js';
import { ComparadorAritmetico } from './application/comparador-aritmetico.js';
import { CuadernilloPipelineService } from './application/cuadernillo-pipeline.service.js';
import {
  COMPARADOR_CUADERNILLO,
  CUADERNILLO_INFORME_STORAGE,
  CUADERNILLO_PIPELINE_REPOSITORY,
  TRANSCRIPTOR_CUADERNILLO,
} from './application/ports/cuadernillo-pipeline.port.js';
import {
  CuadernilloPipelineSqliteRepository,
  CONFIRMAR_OBJETO_INFORME_CUADERNILLO,
} from './infrastructure/cuadernillo-pipeline.sqlite.repository.js';
import { GeminiTranscriptorAdapter } from './infrastructure/gemini-transcriptor.adapter.js';
import { CuadernillosService } from './application/cuadernillos.service.js';
import { CuadernillosWorkerService } from './application/cuadernillos-worker.service.js';
import { CUADERNILLO_STAGE_EXECUTOR_PORT } from './application/ports/cuadernillo-stage-executor.port.js';
import { CUADERNILLOS_REPOSITORY_PORT } from './application/ports/cuadernillos-repository.port.js';
import { CuadernillosSqliteRepository } from './infrastructure/cuadernillos.sqlite.repository.js';
import { CuadernillosController } from './presentation/cuadernillos.controller.js';

@Module({
  imports: [AuthModule, InformesModule],
  controllers: [CuadernillosController],
  providers: [
    CuadernillosService,
    CuadernillosWorkerService,
    CuadernilloPipelineService,
    { provide: TRANSCRIPTOR_CUADERNILLO, useClass: GeminiTranscriptorAdapter },
    { provide: COMPARADOR_CUADERNILLO, useClass: ComparadorAritmetico },
    {
      provide: CUADERNILLO_PIPELINE_REPOSITORY,
      useClass: CuadernilloPipelineSqliteRepository,
    },
    {
      provide: CUADERNILLO_INFORME_STORAGE,
      useExisting: InformeStorageService,
    },
    {
      provide: CONFIRMAR_OBJETO_INFORME_CUADERNILLO,
      useValue: confirmarInformeCuadernillo,
    },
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
