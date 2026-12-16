// SERVER ONLY. fetch that tries again when the connection itself could not be made.
// Some networks drop the first connection to Supabase and accept the next one.

const NOT_CONNECTED = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const TRIES = 5;
/** A read that has not even started to answer by then is asked again. */
const READ_WAIT_MS = 6_000;

function errorCode(e: unknown): string {
  const error = e as { code?: string; cause?: { code?: string } } | null;
  return error?.code ?? error?.cause?.code ?? '';
}

export async function fetchRetry(url: string, init: RequestInit = {}): Promise<Response> {
  const isRead = (init.method ?? 'GET') === 'GET';
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    // Only reads are given up on and repeated: a slow write may already have been done.
    const timer = isRead ? setTimeout(() => controller.abort(), READ_WAIT_MS) : undefined;
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (e) {
      const code = errorCode(e);
      // ECONNRESET can come after a write was received, so it is repeated for reads only.
      const again = controller.signal.aborted || (NOT_CONNECTED.has(code) && (isRead || code !== 'ECONNRESET'));
      if (!again || attempt >= TRIES) throw e;
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
}
