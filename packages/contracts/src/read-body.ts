import { MAX_BODY_BYTES } from './error-event.ts';

/** Gives `null` as soon as the body goes over the limit, without reading the rest. */
export async function readBody(request: Request, limit = MAX_BODY_BYTES): Promise<string | null> {
  if (!request.body) return '';
  const decoder = new TextDecoder();
  const reader = request.body.getReader();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
