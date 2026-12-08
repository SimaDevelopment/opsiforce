import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module';
import { PublishBackups } from './publish-backups';

@Module({
  imports: [GitModule],
  providers: [PublishBackups],
  exports: [PublishBackups],
})
export class PublishBackupModule {}
