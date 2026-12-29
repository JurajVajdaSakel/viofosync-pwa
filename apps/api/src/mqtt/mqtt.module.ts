import { Global, Module } from '@nestjs/common';
import { MqttController } from './mqtt.controller.js';
import { MqttService } from './mqtt.service.js';

@Global()
@Module({
  controllers: [MqttController],
  providers: [MqttService],
  exports: [MqttService],
})
export class MqttModule {}
