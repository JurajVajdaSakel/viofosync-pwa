import { Global, Module } from '@nestjs/common';
import { QueueController } from './queue.controller.js';
import { QueueService } from './queue.service.js';
import { SyncWorkerService } from './sync-worker.service.js';

@Global()
@Module({
  controllers: [QueueController],
  providers: [QueueService, SyncWorkerService],
  exports: [QueueService, SyncWorkerService],
})
export class QueueModule {}
