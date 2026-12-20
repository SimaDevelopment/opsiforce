import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { type Result } from 'ioredis';
import type { MeterValue } from '../../db/schema';
import { MeterSettings, type MeteredProject } from './meter-settings.service';
import { RateLimited, type RateLimitScope } from './rate-limited.exception';

const KEY_PREFIX = 'opsiforce:meter-rate:';
const COMMAND_TIMEOUT_MS = 1000;

const TAKE_TOKENS = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)

local function level(key, capacity, perMs)
  local state = redis.call('HMGET', key, 'tokens', 'at')
  local tokens = tonumber(state[1])
  local at = tonumber(state[2])
  if tokens == nil or at == nil then return capacity end
  return math.min(capacity, tokens + math.max(0, now - at) * perMs)
end

local function store(key, tokens, capacity, perMs)
  redis.call('HSET', key, 'tokens', tostring(tokens - 1), 'at', tostring(now))
  redis.call('PEXPIRE', key, math.ceil(capacity / perMs) + 1000)
end

local projectOn, platformOn = ARGV[1] ~= '', ARGV[3] ~= ''
local projectCapacity, projectPerMs = tonumber(ARGV[1]), tonumber(ARGV[2]) and tonumber(ARGV[2]) / 1000
local platformCapacity, platformPerMs = tonumber(ARGV[3]), tonumber(ARGV[4]) and tonumber(ARGV[4]) / 1000
local project = projectOn and level(KEYS[1], projectCapacity, projectPerMs)
local platform = platformOn and level(KEYS[2], platformCapacity, platformPerMs)

if projectOn and project < 1 then return {1, math.ceil((1 - project) / projectPerMs)} end
if platformOn and platform < 1 then return {2, math.ceil((1 - platform) / platformPerMs)} end

if projectOn then store(KEYS[1], project, projectCapacity, projectPerMs) end
if platformOn then store(KEYS[2], platform, platformCapacity, platformPerMs) end
return {0, 0}
`;

const REFUSING_SCOPES: Record<number, RateLimitScope> = { 1: 'project', 2: 'platform' };

declare module 'ioredis' {
  interface RedisCommander<Context> {
    takeMeterTokens(
      projectKey: string,
      platformKey: string,
      projectBurst: number | '',
      projectRefillPerSecond: number | '',
      platformBurst: number | '',
      platformRatePerSecond: number | ''
    ): Result<[number, number], Context>;
  }
}

@Injectable()
export class MeterRateLimits implements OnModuleDestroy {
  private readonly logger = new Logger(MeterRateLimits.name);
  private readonly redis: Redis;

  constructor(
    private readonly settings: MeterSettings,
    config: ConfigService
  ) {
    this.redis = new Redis(config.getOrThrow<string>('redisUrl'), {
      lazyConnect: true,
      commandTimeout: COMMAND_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
    });
    this.redis.defineCommand('takeMeterTokens', { numberOfKeys: 2, lua: TAKE_TOKENS });
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  async take(meter: MeterValue, project: MeteredProject): Promise<void> {
    const { projectBurst, projectRefillPerSecond, platformRatePerSecond } = await this.settings.forProject(
      meter,
      project
    );
    const projectLimited = projectBurst.value !== null && projectRefillPerSecond.value !== null;
    const platformRate = platformRatePerSecond.value;
    if (!projectLimited && platformRate === null) return;
    let refusal: [number, number];
    try {
      refusal = await this.redis.takeMeterTokens(
        `${KEY_PREFIX}${meter}:project:${project.projectId}`,
        `${KEY_PREFIX}${meter}:platform`,
        projectLimited ? (projectBurst.value ?? '') : '',
        projectLimited ? (projectRefillPerSecond.value ?? '') : '',
        platformRate === null ? '' : Math.max(1, platformRate),
        platformRate ?? ''
      );
    } catch (error) {
      this.logger.warn(
        `Could not check the ${meter} Rate limits for project ${project.projectId}, letting the use through: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    const [refusingScope, waitMs] = refusal;
    const scope = REFUSING_SCOPES[refusingScope];
    if (scope) throw new RateLimited(meter, scope, Math.max(1, Math.ceil(waitMs / 1000)));
  }
}
