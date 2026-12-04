/**
 * Read a request body as text, stopping as soon as it passes `limit` bytes.
 * A body with no declared length (chunked) is cut off at the limit rather than
 * read to its end, so a client cannot make the Worker buffer an unbounded body.
 * Returns null when the body is over the limit, and "" when there is no body.
 */
export async function readCappedText(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
