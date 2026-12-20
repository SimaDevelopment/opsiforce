import { BadRequestException } from '@nestjs/common';
import { isBaseFormatId, type BaseFormatId } from './base-formats';
import type { ProjectModelProviderSwitch, ProjectSideSave, SaveProjectModelProvidersDto } from './model-provider.types';
import type { ProjectKeyType } from './project-provider-configs';
import { displayKeyOf } from './provider-display-names';

const PROJECT_KEY_TYPES: ReadonlySet<string> = new Set<ProjectKeyType>(['chat', 'backend']);
const PROJECT_SWITCH_FIELDS = new Set(['name', 'baseFormat', 'enabled']);

export function parseProjectKeyType(side: string | undefined): ProjectKeyType {
  if (side === undefined || !PROJECT_KEY_TYPES.has(side)) throw new BadRequestException(`Unknown side: ${side}`);
  return side as ProjectKeyType;
}

export function parseBaseFormatQuery(baseFormat: string | undefined): BaseFormatId | null {
  return baseFormat && isBaseFormatId(baseFormat) ? baseFormat : null;
}

function parseProjectSwitches(input: unknown): ProjectModelProviderSwitch[] {
  if (!Array.isArray(input)) throw new BadRequestException('providers must be a list');
  const seen = new Set<string>();
  return input.map((entry: Record<string, unknown> | null) => {
    if (typeof entry?.name !== 'string') throw new BadRequestException('Each provider needs a name');
    if (Object.keys(entry).some((field) => !PROJECT_SWITCH_FIELDS.has(field))) {
      throw new BadRequestException('A Project only switches providers on or off; weights stay the Organization’s');
    }
    const { name, baseFormat, enabled } = entry;
    if (baseFormat !== null && !(typeof baseFormat === 'string' && isBaseFormatId(baseFormat))) {
      throw new BadRequestException(`${name} needs its Base format`);
    }
    if (typeof enabled !== 'boolean') throw new BadRequestException(`${name}: enabled must be true or false`);
    const key = displayKeyOf(name, baseFormat);
    if (seen.has(key)) throw new BadRequestException(`${name} is listed twice`);
    seen.add(key);
    return { name, baseFormat, enabled };
  });
}

export function parseProjectSideSave(
  body: Partial<Record<keyof SaveProjectModelProvidersDto, unknown>> | undefined
): ProjectSideSave {
  const newProvidersOn = body?.newProvidersOn;
  if (newProvidersOn !== undefined && typeof newProvidersOn !== 'boolean') {
    throw new BadRequestException('newProvidersOn must be true or false');
  }
  return {
    providers: parseProjectSwitches(body?.providers),
    newProvidersOn,
    acknowledgeAgentWarning: body?.acknowledgeAgentWarning === true,
  };
}
