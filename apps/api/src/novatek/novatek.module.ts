import { Global, Module } from '@nestjs/common';
import { NovatekController } from './novatek.controller.js';
import { NovatekService } from './novatek.service.js';
import { ViewfinderController } from './viewfinder.controller.js';
import { ViewfinderService } from './viewfinder.service.js';

@Global()
@Module({
  controllers: [NovatekController, ViewfinderController],
  providers: [NovatekService, ViewfinderService],
  exports: [NovatekService, ViewfinderService],
})
export class NovatekModule {}
