import { Global, Module } from '@nestjs/common';
import { CamerasController } from './cameras.controller.js';
import { CamerasService } from './cameras.service.js';
import { CameraConnectionCoordinator } from './coordinator.service.js';

@Global()
@Module({
  controllers: [CamerasController],
  providers: [CamerasService, CameraConnectionCoordinator],
  exports: [CamerasService, CameraConnectionCoordinator],
})
export class CamerasModule {}
