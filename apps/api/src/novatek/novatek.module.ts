import { Global, Module } from '@nestjs/common';
import { NovatekController } from './novatek.controller.js';
import { NovatekService } from './novatek.service.js';

@Global()
@Module({
  controllers: [NovatekController],
  providers: [NovatekService],
  exports: [NovatekService],
})
export class NovatekModule {}
