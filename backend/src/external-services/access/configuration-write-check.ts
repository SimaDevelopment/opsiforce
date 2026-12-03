import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../common/error-message';
import type { ProjectViewer } from '../../project/project-access';
import type { ConfigurationValues } from '../configuration/configuration-values';
import type { PlatformCallTarget } from '../gate/service-dispatcher';
import type { RegisteredService } from '../registry/service-registry';
import { AccessQuestions } from './access-questions';
import { couldNotCheckMessage, notAllowedToUseMessage, type AccessRefusalKind } from './access-refusal';
import { isAllowedToUse } from './allowed-users';

export const CONFIGURATION_NOT_ALLOWED = 'configuration-not-allowed';

export interface WriteRefusal {
  kind: AccessRefusalKind;
  setting?: string;
  message: string;
}

export interface ConfigurationWrite {
  writer: ProjectViewer;
  service: RegisteredService;
  caller: Omit<PlatformCallTarget, 'tenantId' | 'user'> | null;
  projectConfiguration: ConfigurationValues;
}

export class ConfigurationNotAllowed extends ForbiddenException {
  constructor({ setting, message }: WriteRefusal) {
    super({ code: CONFIGURATION_NOT_ALLOWED, ...(setting === undefined ? {} : { setting }), message });
  }
}

@Injectable()
export class ConfigurationWriteCheck {
  private readonly logger = new Logger(ConfigurationWriteCheck.name);

  constructor(private readonly questions: AccessQuestions) {}

  async refusalOf(write: ConfigurationWrite): Promise<WriteRefusal | null> {
    const { writer, service } = write;
    const name = service.manifest.displayName;
    if (!(await isAllowedToUse(writer.tenantId, writer.userId, service.id))) {
      return { kind: 'not-allowed-to-use', message: notAllowedToUseMessage(name) };
    }
    if (service.origin !== 'custom' && !service.defined?.definition.canAccessProject) return null;
    try {
      const answer = await this.questions.ask(service, write.projectConfiguration, {
        ...write.caller,
        tenantId: writer.tenantId,
        user: writer.userId,
      });
      if (answer.allowed) return null;
      const { allowed: _allowed, ...refusal } = answer;
      return { kind: 'not-allowed', ...refusal };
    } catch (error) {
      this.logger.warn(`canAccessProject of "${service.slug}" couldn't answer a write: ${errorMessage(error)}`);
      return { kind: 'unavailable', message: `${couldNotCheckMessage(name)} Try again in a moment.` };
    }
  }

  async assertAllowed(write: ConfigurationWrite): Promise<void> {
    const refusal = await this.refusalOf(write);
    if (refusal) throw new ConfigurationNotAllowed(refusal);
  }
}
