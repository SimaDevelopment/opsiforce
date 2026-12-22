import { createHash } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SUFFIX_LENGTH = 14;

export function stableOpencodeId(prefix: 'msg_' | 'ses_', at: number, key: string): string {
  const current = BigInt(at) * 0x1000n;
  const value = prefix === 'ses_' ? ~current : current;
  const time = Array.from({ length: 6 }, (_, index) =>
    Number((value >> BigInt(40 - 8 * index)) & 0xffn)
      .toString(16)
      .padStart(2, '0')
  ).join('');
  const digest = createHash('sha256').update(`${prefix}${key}:${at}`).digest();
  const suffix = Array.from(digest.subarray(0, SUFFIX_LENGTH), (byte) => BASE62[byte % 62]).join('');
  return prefix + time + suffix;
}
