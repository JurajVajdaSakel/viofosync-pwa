import { Global, Module } from '@nestjs/common';
import { ImportsController } from './imports.controller.js';

@Global()
@Module({
  controllers: [ImportsController],
})
export class ImportsModule {}
