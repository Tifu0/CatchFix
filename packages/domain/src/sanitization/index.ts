import type { ErrorEvent } from '@catchfix/contracts';
import { sanitizeMessage } from './message.ts';
import { sanitizeErrorType, sanitizeFunction, sanitizePath } from './source.ts';

export { sanitizeErrorType, sanitizeFunction, sanitizeMessage, sanitizePath };

export function sanitizeEvent(event: ErrorEvent): ErrorEvent {
  return {
    ...event,
    errorType: sanitizeErrorType(event.errorType),
    message: sanitizeMessage(event.message),
    frames: event.frames.map((frame) => ({
      ...frame,
      file: sanitizePath(frame.file),
      function: sanitizeFunction(frame.function),
    })),
  };
}
