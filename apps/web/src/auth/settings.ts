const MIN_SECRET = 32;

export interface PanelSettings {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly allowedIds: ReadonlySet<string>;
  readonly sessionSecret: string;
}

/** Gives `null` if anything is missing. The panel then stays closed. */
export function readSettings(
  environment: Readonly<Record<string, string | undefined>>,
): PanelSettings | null {
  const clientId = environment['GITHUB_APP_CLIENT_ID'];
  const clientSecret = environment['GITHUB_APP_CLIENT_SECRET'];
  const sessionSecret = environment['PANEL_SESSION_SECRET'];
  const ids = (environment['PANEL_ALLOWED_GITHUB_IDS'] ?? '').split(',').map((id) => id.trim());
  const areIds = ids.every((id) => /^[1-9][0-9]*$/.test(id));
  if (!clientId || !clientSecret || !areIds) return null;
  if (!sessionSecret || sessionSecret.length < MIN_SECRET) return null;
  return { clientId, clientSecret, allowedIds: new Set(ids), sessionSecret };
}
