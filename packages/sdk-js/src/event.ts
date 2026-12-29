import type { ErrorEvent } from '@catchfix/contracts';
import {
  sanitizeErrorType,
  sanitizeFunction,
  sanitizeMessage,
  sanitizePath,
} from '@catchfix/domain/sanitization';
import { parseStack, type RawFrame } from './stack.ts';

export type Description = Pick<ErrorEvent, 'errorType' | 'message' | 'frames'>;

export const isError = (value: unknown): value is Error =>
  value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';

/** Everything that is read from an error. It never raises, whatever the error does. */
export function describeError(error: unknown): Description {
  if (!isError(error)) {
    const message = typeof error === 'string' ? sanitizeMessage(error) : '';
    return { errorType: 'UnhandledRejection', message, frames: [] };
  }
  return {
    errorType: sanitizeErrorType(readText(error, 'name')),
    message: sanitizeMessage(readText(error, 'message')),
    frames: readFrames(error).map((frame) => ({
      file: sanitizePath(frame.file),
      function: sanitizeFunction(frame.function),
      line: frame.line || null,
      column: frame.column || null,
      inApp: isOwnCode(frame.file),
    })),
  };
}

export function readFrames(error: Error): RawFrame[] {
  return parseStack(readText(error, 'stack'), readText(error, 'message'));
}

function readText(error: Error, field: 'name' | 'message' | 'stack'): string {
  try {
    const value: unknown = error[field];
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

const isOwnCode = (file: string) =>
  !/^node:|<anonymous>|[\\/]node_modules[\\/]|^[a-z-]+-extension:/.test(file);
