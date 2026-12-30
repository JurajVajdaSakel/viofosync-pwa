import { Global, Module } from '@nestjs/common';
import { EncoderProbeService } from '../exports/encoder-probe.service.js';
import { DeriveService } from './derive.service.js';

@Global()
@Module({
  providers: [EncoderProbeService, DeriveService],
  exports: [EncoderProbeService, DeriveService],
})
export class MediaModule {}
