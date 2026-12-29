const MAX_STACK = 50_000;
const MAX_LINE = 2_000;
const MAX_FRAMES = 50;

export interface RawFrame {
  readonly file: string;
  readonly function: string | null;
  readonly line: number;
  readonly column: number;
}

/** Reads V8, Firefox and Safari stacks. A frame without a position is left out. */
export function parseStack(stack: string, message: string): RawFrame[] {
  const frames: RawFrame[] = [];
  for (const line of withoutMessage(stack, message).slice(0, MAX_STACK).split('\n')) {
    const frame = line.length <= MAX_LINE ? parseLine(line.trim()) : null;
    if (frame) frames.push(frame);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

/** V8 starts the stack with "Name: message", and a line of the message could look like a frame. */
function withoutMessage(stack: string, message: string): string {
  if (message === '') return stack;
  const start = stack.indexOf(message);
  const isHeader = start >= 0 && !stack.slice(0, start).includes('\n');
  return isHeader ? stack.slice(start + message.length) : stack;
}

function parseLine(line: string): RawFrame | null {
  if (line.startsWith('at ')) {
    const call = line.slice(3);
    const open = call.endsWith(')') ? call.lastIndexOf(' (') : -1;
    if (open < 0) return toFrame(null, call.replace(/^async /, ''));
    return toFrame(call.slice(0, open), call.slice(open + 2, -1));
  }
  const at = line.indexOf('@');
  const location = line.slice(at + 1);
  return /^[a-z-]+:\/\//.test(location) ? toFrame(line.slice(0, Math.max(at, 0)), location) : null;
}

function toFrame(name: string | null, location: string): RawFrame | null {
  const position = /:(\d{1,9}):(\d{1,9})$/.exec(location);
  if (!position) return null;
  return {
    file: location.slice(0, position.index),
    function: name || null,
    line: Number(position[1]),
    column: Number(position[2]),
  };
}
