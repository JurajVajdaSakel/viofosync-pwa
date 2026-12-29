import { Global, Module } from '@nestjs/common';
import { DebugController } from './debug.controller.js';

@Global()
@Module({
  controllers: [DebugController],
})
export class DebugModule {}
