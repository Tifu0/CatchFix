/** Compared with the last segment of the error type. */
const TRANSIENT_TYPES: ReadonlySet<string> = new Set(
  `
AbortError CancelledError ChunkLoadError TimeoutError Timeout
ConnectionError ConnectionAbortedError ConnectionRefusedError ConnectionResetError BrokenPipeError
ConnectError ConnectTimeout ReadTimeout WriteTimeout PoolTimeout ReadError WriteError
RemoteProtocolError ConnectionTimeout ClientConnectorError ServerDisconnectedError gaierror
OperationalError ConnectionDoesNotExistError CannotConnectNowError TooManyConnectionsError
`
    .trim()
    .split(/\s+/),
);

/** Network failures that runtimes report as a plain `TypeError` or `Error`. */
const TRANSIENT_MESSAGES: readonly RegExp[] = [
  /^(?:fetch failed|Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.)$/,
  /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH)\b/,
];

/** `message` must already be masked. An unknown message is never transient. */
export function isTransient(errorType: string, message: string): boolean {
  const name = errorType.slice(errorType.lastIndexOf('.') + 1);
  return TRANSIENT_TYPES.has(name) || TRANSIENT_MESSAGES.some((pattern) => pattern.test(message));
}
