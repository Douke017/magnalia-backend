import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ParalelosModule } from './modules/paralelos/paralelos.module.js';

@Module({
  imports: [AppConfigModule, DatabaseModule, AuthModule, ParalelosModule],
})
export class AppModule {}
