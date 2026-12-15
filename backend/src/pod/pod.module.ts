import { Module } from '@nestjs/common';
import { PodService } from './pod.service';
import { PodCacheService } from './pod.cache.service';
import { StartupRerun } from './startup-rerun';

@Module({
  providers: [PodService, PodCacheService, StartupRerun],
  exports: [PodService, PodCacheService, StartupRerun],
})
export class PodModule {}
