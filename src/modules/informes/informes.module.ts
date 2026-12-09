import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InformeStorageService } from './application/informe-storage.service.js';
import { InformesService } from './application/informes.service.js';
import { INFORME_PDF_GENERATOR_PORT } from './application/ports/informe-pdf-generator.port.js';
import { INFORMES_REPOSITORY_PORT } from './application/ports/informes-repository.port.js';
import { InformesSqliteRepository } from './infrastructure/informes.sqlite.repository.js';
import { TypstCliCompilerAdapter } from './infrastructure/typst-cli-compiler.adapter.js';
import { InformesController } from './presentation/informes.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [InformesController],
  providers: [
    InformesService,
    InformeStorageService,
    { provide: INFORMES_REPOSITORY_PORT, useClass: InformesSqliteRepository },
    {
      provide: INFORME_PDF_GENERATOR_PORT,
      useFactory: () =>
        new TypstCliCompilerAdapter(
          process.env['TYPST_BIN']?.trim() || 'typst',
        ),
    },
  ],
  exports: [INFORME_PDF_GENERATOR_PORT, InformeStorageService],
})
export class InformesModule {}
