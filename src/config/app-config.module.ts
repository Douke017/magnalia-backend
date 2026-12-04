import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_CONFIG_KEY, type AppConfig, validateAppEnv } from './app.config.js';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
  ],
  providers: [
    {
      provide: APP_CONFIG_KEY,
      useFactory: (): AppConfig => validateAppEnv(process.env),
    },
  ],
  exports: [APP_CONFIG_KEY],
})
export class AppConfigModule {}
