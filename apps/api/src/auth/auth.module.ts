import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { CsrfGuard, SessionGuard } from './auth.guards.js';
import { AuthService } from './auth.service.js';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, SessionGuard, CsrfGuard],
  exports: [AuthService, SessionGuard, CsrfGuard],
})
export class AuthModule {}
