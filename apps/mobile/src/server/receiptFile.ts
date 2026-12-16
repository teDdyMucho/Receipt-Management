import { HttpError } from './http';
import { officeRows, ownedBy } from './office';
import { safeEqual, sign, type SessionUser } from './session';

// SERVER ONLY. Opening a receipt's file. The file is text inside the office
// database, so the server hands out a link to itself that works for five minutes
// and sends the file from there. Phones and browsers open that like any PDF.

const VALID_MS = 5 * 60 * 1000;

/** The kind of file, from its first bytes (one character per byte). Nothing else is ever sent out. */
function sniff(start: string): { type: string; ext: string } | null {
  if (start.startsWith('%PDF')) return { type: 'application/pdf', ext: 'pdf' };
  if (start.startsWith('\xff\xd8\xff')) return { type: 'image/jpeg', ext: 'jpg' };
  if (start.startsWith('\x89PNG')) return { type: 'image/png', ext: 'png' };
  return null;
}

/**
 * The `image` column as a file. It is plain base64 of a PDF; a data URL and
 * Postgres bytea text ("\x" and hex) from older versions are understood too.
 */
export function decodeFile(value: string | null | undefined): { bytes: Uint8Array<ArrayBuffer>; type: string; ext: string } | null {
  let text = (value ?? '').trim();
  let binary = '';
  if (text.startsWith('\\x')) {
    for (let i = 2; i + 1 < text.length; i += 2) binary += String.fromCharCode(parseInt(text.slice(i, i + 2), 16));
    if (!sniff(binary)) {
      text = binary.trim();
      binary = '';
    }
  }
  if (!binary) {
    try {
      binary = atob(text.replace(/^data:[^,]*,/i, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/'));
    } catch {
      return null;
    }
  }
  const kind = sniff(binary);
  if (!kind) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes, ...kind };
}

/** Step 1, for someone who is signed in: a link to the file. */
export async function receiptFileUrl(user: SessionUser, id: string | null, request: Request): Promise<{ url: string; content_type: string }> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError('Receipt not found.', 404, 'not_found');
  const owner = user.kind === 'access' ? ownedBy(user.name) : '';
  const row = (await officeRows<{ image: string | null }>(`receipt?id=eq.${id}${owner}&select=image`))[0];
  if (!row) throw new HttpError('Receipt not found.', 404, 'not_found');
  const file = decodeFile(row.image);
  if (!file) throw new HttpError('This receipt has no file.', 404, 'no_file');

  const expires = Date.now() + VALID_MS;
  const address = new URL(request.url);
  // Behind the host's proxy the request can look like plain http.
  if (address.hostname.endsWith('.expo.app')) address.protocol = 'https:';
  const signature = await sign(`file:${id}:${expires}`);
  return { url: `${address.origin}/api/receipts/raw?id=${id}&until=${expires}&key=${signature}`, content_type: file.type };
}

/** Step 2, without a sign in: the file itself, for whoever has a valid link. */
export async function rawFile(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const id = query.get('id') ?? '';
  const until = Number(query.get('until'));
  const valid = /^[0-9a-f-]{36}$/i.test(id) && Number.isSafeInteger(until) && safeEqual(query.get('key') ?? '', await sign(`file:${id}:${until}`));
  if (!valid) throw new HttpError('Receipt not found.', 404, 'not_found');
  if (until < Date.now()) throw new HttpError('This link has expired. Open the receipt again.', 410, 'expired');

  const file = decodeFile((await officeRows<{ image: string | null }>(`receipt?id=eq.${id}&select=image`))[0]?.image);
  if (!file) throw new HttpError('This receipt has no file.', 404, 'no_file');
  return new Response(file.bytes, {
    headers: {
      'Content-Type': file.type,
      'Content-Disposition': `inline; filename="receipt.${file.ext}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      // The PDF viewer on Android reads the file from inside a page of its own.
      'Access-Control-Allow-Origin': '*',
    },
  });
}
