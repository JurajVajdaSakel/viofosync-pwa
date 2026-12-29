import { Module } from '@nestjs/common';
import { ArchiveModule } from '../archive/archive.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigModule } from '../config/config.module.js';
import { DbModule } from '../db/db.module.js';
import { EditorModule } from '../editor/editor.module.js';
import { HubModule } from '../hub/hub.module.js';
import { EncoderProbeService } from './encoder-probe.service.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

@Module({
  imports: [ConfigModule, DbModule, AuthModule, HubModule, ArchiveModule, EditorModule],
  controllers: [ExportsController],
  providers: [EncoderProbeService, ExportsService],
  exports: [ExportsService],
})
export class ExportsModule {}
