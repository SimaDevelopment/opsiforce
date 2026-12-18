export type AuthorizationParams = Record<string, string>;

export const STAY_SIGNED_IN_WITH_GOOGLE: AuthorizationParams = { access_type: 'offline', prompt: 'consent' };

export function formatAuthorizationParams(params: AuthorizationParams | undefined): string {
  return Object.entries(params ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

export function parseAuthorizationParams(text: string): { params: AuthorizationParams } | { error: string } {
  const params: Array<[string, string]> = [];
  for (const line of text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)) {
    const separator = line.indexOf('=');
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (separator <= 0 || !key || !value) {
      return { error: `Write each sign-in parameter on its own line as name=value, not "${line}"` };
    }
    params.push([key, value]);
  }
  return { params: Object.fromEntries(params) };
}

export function normalizedAuthorizationParams(text: string): string {
  const parsed = parseAuthorizationParams(text);
  return 'params' in parsed ? formatAuthorizationParams(parsed.params) : text;
}

export function signsInWithGoogle(discoveryUrl: string | undefined): boolean {
  if (!discoveryUrl || !URL.canParse(discoveryUrl.trim())) return false;
  return new URL(discoveryUrl.trim()).hostname === 'accounts.google.com';
}

export function staysSignedInWithGoogle(text: string): boolean {
  const parsed = parseAuthorizationParams(text);
  return (
    'params' in parsed &&
    Object.entries(STAY_SIGNED_IN_WITH_GOOGLE).every(([key, value]) => parsed.params[key] === value)
  );
}
