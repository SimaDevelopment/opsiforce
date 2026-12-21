import { lookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, buildConnector, fetch, type RequestInit as UndiciRequestInit } from 'undici';

const INTERNAL_RANGES: ReadonlyArray<[string, number, 'ipv4' | 'ipv6']> = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['::1', 128, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
];

const internal = new BlockList();
for (const [network, prefix, family] of INTERNAL_RANGES) internal.addSubnet(network, prefix, family);

const MAPPED_IPV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

export class InternalProviderAddress extends Error {
  constructor(readonly host: string) {
    super(`${host} is an address inside the platform's network, which OAuth calls never reach`);
  }
}

export function isInternalAddress(address: string): boolean {
  const mapped = MAPPED_IPV4.exec(address)?.[1];
  if (mapped !== undefined) return internal.check(mapped, 'ipv4');
  return internal.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

function internalAllowed(): boolean {
  return process.env.OAUTH_PROVIDERS_MAY_BE_INTERNAL === 'true';
}

type LookupCallback = (error: Error | null, address: string | LookupAddress[], family?: number) => void;

function publicLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback): void {
  lookup(hostname, { ...options, all: true } as LookupAllOptions, (error, addresses) => {
    if (error) return callback(error, []);
    if (!internalAllowed() && addresses.some(({ address }) => isInternalAddress(address)))
      return callback(new InternalProviderAddress(hostname), []);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

const connect = buildConnector({ lookup: publicLookup } as buildConnector.BuildOptions);

const providers = new Agent({
  connect: (options, callback) => {
    const literal = options.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) !== 0 && !internalAllowed() && isInternalAddress(literal)) {
      callback(new InternalProviderAddress(options.hostname), null);
      return;
    }
    connect(options, callback);
  },
});

export async function fetchProvider(url: string, init: RequestInit): Promise<Response> {
  try {
    return (await fetch(url, { ...(init as UndiciRequestInit), dispatcher: providers })) as unknown as Response;
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    throw cause instanceof InternalProviderAddress ? cause : error;
  }
}
