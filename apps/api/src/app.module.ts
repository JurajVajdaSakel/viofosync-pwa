import { Module } from '@nestjs/common';
import { ArchiveModule } from './archive/archive.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CamerasModule } from './cameras/cameras.module.js';
import { ConfigModule } from './config/config.module.js';
import { SettingsController } from './config/settings.controller.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { DbModule } from './db/db.module.js';
import { DebugModule } from './debug/debug.module.js';
import { EditorModule } from './editor/editor.module.js';
import { ExportsModule } from './exports/exports.module.js';
import { GpsModule } from './gps/gps.module.js';
import { HubModule } from './hub/hub.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { LogsModule } from './logs/logs.module.js';
import { MediaModule } from './media/media.module.js';
import { MqttModule } from './mqtt/mqtt.module.js';
import { NotifyModule } from './notify/notify.module.js';
import { NovatekModule } from './novatek/novatek.module.js';
import { QueueModule } from './queue/queue.module.js';
import { SetupController } from './setup/setup.controller.js';
import { SharesModule } from './shares/shares.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    AuthModule,
    HubModule,
    LogsModule,
    GpsModule,
    MediaModule,
    CamerasModule,
    NovatekModule,
    StorageModule,
    ArchiveModule,
    DashboardModule,
    QueueModule,
    ImportsModule,
    DebugModule,
    EditorModule,
    ExportsModule,
    SharesModule,
    NotifyModule,
    MqttModule,
  ],
  controllers: [SettingsController, SetupController],
})
export class AppModule {}
