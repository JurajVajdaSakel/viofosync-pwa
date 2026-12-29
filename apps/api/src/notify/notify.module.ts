import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigModule } from '../config/config.module.js';
import { DbModule } from '../db/db.module.js';
import { LogsModule } from '../logs/logs.module.js';
import { NotifyController } from './notify.controller.js';
import { NotifyService } from './notify.service.js';

@Global()
@Module({
  imports: [ConfigModule, DbModule, AuthModule, LogsModule],
  controllers: [NotifyController],
  providers: [NotifyService],
  exports: [NotifyService],
})
export class NotifyModule {}
