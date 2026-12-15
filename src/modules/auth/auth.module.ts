import { Module } from '@nestjs/common';
import { AuthService } from './application/auth.service.js';
import { AUTH_REPOSITORY_PORT } from './application/ports/auth-repository.port.js';
import { IDENTITY_PROVIDER_PORT } from './application/ports/identity-provider.port.js';
import { AuthPostgresRepository } from './infrastructure/auth.postgres.repository.js';
import { GoogleOidcAdapter } from './infrastructure/google-oidc.adapter.js';
import { AuthController } from './presentation/auth.controller.js';
import { TeacherAuthGuard } from './presentation/guards/teacher-auth.guard.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    TeacherAuthGuard,
    {
      provide: AUTH_REPOSITORY_PORT,
      useClass: AuthPostgresRepository,
    },
    {
      provide: IDENTITY_PROVIDER_PORT,
      useClass: GoogleOidcAdapter,
    },
  ],
  exports: [AuthService, TeacherAuthGuard],
})
export class AuthModule {}
