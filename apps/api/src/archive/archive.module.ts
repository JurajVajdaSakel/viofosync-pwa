import { Global, Module } from '@nestjs/common';
import { ArchiveController } from './archive.controller.js';
import { ArchiveSearchService } from './archive-search.service.js';
import { ArchiveService } from './archive.service.js';

@Global()
@Module({
  controllers: [ArchiveController],
  providers: [ArchiveService, ArchiveSearchService],
  exports: [ArchiveService, ArchiveSearchService],
})
export class ArchiveModule {}
