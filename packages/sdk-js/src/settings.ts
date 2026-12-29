export interface Settings {
  readonly endpoint: string | undefined;
  readonly apiKey: string | undefined;
  readonly commit: string | undefined;
  readonly environment: string | undefined;
}

/** Gives the name of the first setting that is missing or not valid, never its value. */
export function findWrongSetting(options: Settings): string | null {
  if (!isSafeEndpoint(options.endpoint ?? '')) return 'endpoint';
  if (!/^cfx_[A-Za-z0-9_-]{43}$/.test(options.apiKey ?? '')) return 'apiKey';
  if (!/^[0-9a-f]{40}$/.test(options.commit ?? '')) return 'commit';
  const environments = ['production', 'preview', 'development'];
  return environments.includes(options.environment ?? '') ? null : 'environment';
}

function isSafeEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname } = new URL(endpoint);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return protocol === 'https:' || (protocol === 'http:' && isLocal);
}
