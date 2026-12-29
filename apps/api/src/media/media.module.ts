import { Global, Module } from '@nestjs/common';
import { DeriveService } from './derive.service.js';

@Global()
@Module({
  providers: [DeriveService],
  exports: [DeriveService],
})
export class MediaModule {}
