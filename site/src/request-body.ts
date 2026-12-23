// How a route reads a body it caps.

/**
 * The body's text when it is at most `max` UTF-8 bytes, else null. A `Content-Length` over `max` is refused
 * before the body is read; the text's own byte length is checked whatever the header says.
 */
export async function readCapped(req: Request, max: number): Promise<string | null> {
  const header = req.headers.get('Content-Length');
  if (header !== null) {
    const length = Number(header);
    if (Number.isFinite(length) && length > max) return null;
  }
  const text = await req.text();
  return new TextEncoder().encode(text).length > max ? null : text;
}

/** The parsed text when it is a plain object, else null. */
export function objectOf(text: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
