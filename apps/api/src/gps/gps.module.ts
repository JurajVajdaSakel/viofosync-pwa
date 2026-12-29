import { Global, Module } from '@nestjs/common';
import { GeocodeService } from './geocode.service.js';

@Global()
@Module({
  providers: [GeocodeService],
  exports: [GeocodeService],
})
export class GpsModule {}
