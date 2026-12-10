import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CuadernillosModule } from './modules/cuadernillos/cuadernillos.module.js';
import { ExamenesModule } from './modules/examenes/examenes.module.js';
import { InformesModule } from './modules/informes/informes.module.js';
import { ParalelosModule } from './modules/paralelos/paralelos.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    StorageModule,
    AuthModule,
    ParalelosModule,
    ExamenesModule,
    InformesModule,
    CuadernillosModule,
  ],
})
export class AppModule {}
