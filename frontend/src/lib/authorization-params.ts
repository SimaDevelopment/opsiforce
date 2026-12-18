export type AuthorizationParams = Record<string, string>;

export const STAY_SIGNED_IN_WITH_GOOGLE: AuthorizationParams = { access_type: 'offline', prompt: 'consent' };

export function formatAuthorizationParams(params: AuthorizationParams | undefined): string {
  return Object.entries(params ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
}

export function parseAuthorizationParams(text: string): { params: AuthorizationParams } | { error: string } {
  const params: AuthorizationParams = {};
  for (const pair of text.split(/\s+/).filter(Boolean)) {
    const separator = pair.indexOf('=');
    if (separator <= 0 || separator === pair.length - 1) {
      return { error: `Write each sign-in parameter as name=value, not "${pair}"` };
    }
    params[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return { params };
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
