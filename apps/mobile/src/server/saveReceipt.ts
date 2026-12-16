import type { ExtractedFields, ReceiptDetails } from '@lionrock/shared';
import { HttpError } from './http';
import { appLink, officeInsert, officeRows, officeWrite } from './office';
import { jpegToPdf } from './pdf';

// SERVER ONLY. Saves one receipt in the office database, in the same form the
// office system uses: one row, with the file as a PDF inside it. File and details
// are one write, so there is never a row without its file.

export interface SaveReceiptInput {
  client_uuid: string;
  identity: string;
  device_id?: string;
  app_version?: string;
  platform?: string;
  taken_at: string;
  file_name: string;
  content_type: string;
  file_size: number;
  checksum_sha256: string;
  details?: Partial<ReceiptDetails>;
  details_confirmed?: boolean;
  extracted?: ExtractedFields | null;
  base64: string;
}

const ALLOWED = ['image/jpeg', 'image/png', 'application/pdf'];
const MAX_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBytes(base64: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new HttpError('The file was damaged on the way. It will be sent again.', 400, 'bad_file');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In pieces: passing millions of values to one call is refused.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export async function saveReceipt(input: SaveReceiptInput) {
  if (!UUID.test(input.client_uuid ?? '')) throw new HttpError('client_uuid is missing or invalid.', 400, 'bad_request');
  if (!ALLOWED.includes(input.content_type)) throw new HttpError('Unsupported file type.', 400, 'bad_content_type');
  if (!input.base64) throw new HttpError('The file is missing.', 400, 'bad_file');
  const id = input.client_uuid.toLowerCase();
  const user = input.identity.trim();
  const link = appLink(user);

  // 1. The bytes must be exactly what the phone hashed.
  const bytes = toBytes(input.base64);
  if (bytes.length > MAX_BYTES) throw new HttpError('The file is too large.', 400, 'too_large');
  const checksum = await sha256Hex(bytes);
  if (checksum !== input.checksum_sha256) throw new HttpError('The file was damaged on the way. It will be sent again.', 400, 'checksum_mismatch');

  // 2. A photo becomes a PDF, like everywhere in the office system.
  const pdf = input.content_type === 'image/jpeg' ? jpegToPdf(bytes) : null;
  const name = blank(input.file_name) ?? 'receipt';
  const filename = pdf ? `${name.replace(/\.[^.]+$/, '')}.pdf` : name;

  // 3. One row per id, so a retry never makes a duplicate.
  const d = input.details ?? {};
  const details = {
    receipt_date: blank(d.receipt_date),
    total: blank(d.total)?.replace(/^\$/, '') ?? null,
    work_order: blank(d.work_order),
    tenant_address: blank(d.tenant_address),
    type: blank(d.type),
    type_other: blank(d.type_other),
  };
  const added = await officeInsert({
    id,
    ...details,
    user,
    link,
    filename,
    image: pdf ? toBase64(pdf) : input.base64,
    done_status: false,
    created_at: new Date().toISOString(),
  });
  if (!added) {
    // The row is there already: an earlier try arrived, but its answer did not reach the phone.
    const there = (await officeRows<{ user: string | null; link: string | null }>(`receipt?id=eq.${id}&select=user,link`))[0];
    if (there?.user !== user || there.link !== link) throw new HttpError('This receipt could not be saved.', 409, 'conflict');
    await officeWrite('PATCH', id, details);
  }
  return { client_uuid: input.client_uuid, receipt_id: id, checksum, status: 'synced' as const, added };
}
