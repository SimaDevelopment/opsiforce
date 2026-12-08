import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { WORKSPACE_CLEANUP_QUEUE } from '../cleanup/workspace-cleanup.processor';
import { CephfsDirectoryUsageStrategy } from './cephfs-directory-usage.strategy';
import { DIRECTORY_USAGE_STRATEGY, type DirectoryUsageStrategy } from './directory-usage.strategy';
import { HostPathDirectoryUsageStrategy } from './hostpath-directory-usage.strategy';
import { PlatformStorageController } from './platform-storage.controller';
import { PlatformStorageSnapshotService } from './platform-storage-snapshot.service';
import { PlatformStorageService } from './platform-storage.service';

@Module({
  imports: [BullModule.registerQueue({ name: WORKSPACE_CLEANUP_QUEUE })],
  controllers: [PlatformStorageController],
  providers: [
    PlatformStorageService,
    PlatformStorageSnapshotService,
    {
      provide: DIRECTORY_USAGE_STRATEGY,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): DirectoryUsageStrategy =>
        configService.getOrThrow<'cephfs' | 'hostPath'>('storageType') === 'hostPath'
          ? new HostPathDirectoryUsageStrategy(configService)
          : new CephfsDirectoryUsageStrategy(configService),
    },
  ],
  exports: [DIRECTORY_USAGE_STRATEGY],
})
export class StorageModule {}
