/**
 * Response and body helpers shared by the uplink functions. Web-standard APIs
 * only (Request, Response, ReadableStream), so the handlers that use them run
 * under `deno test` with no server and no network.
 */

/** A JSON response that no proxy or client may cache: some carry a secret. */
export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

/** `{ ok: false, error, ...extra }` - the machine-readable failure every handler returns. */
export function fail(status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return json(status, { ok: false, error, ...extra }, headers);
}

/**
 * The request body, or null once it passes `max` bytes.
 *
 * ⚠️ READ WITH A CAP, NOT req.arrayBuffer(). Content-Length is checked first,
 * but a chunked request has none and a client can lie in it; reading the whole
 * stream before measuring it would let any caller make the function buffer
 * whatever it sends.
 */
export async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = req.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

/** UTF-8 text then JSON, or undefined when either step fails. */
export function parseJsonBody(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}
