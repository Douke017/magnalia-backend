import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BookletsModule } from './modules/booklets/booklets.module.js';
import { ExamsModule } from './modules/exams/exams.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { SectionsModule } from './modules/sections/sections.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    StorageModule,
    AuthModule,
    SectionsModule,
    ExamsModule,
    ReportsModule,
    BookletsModule,
  ],
})
export class AppModule {}
