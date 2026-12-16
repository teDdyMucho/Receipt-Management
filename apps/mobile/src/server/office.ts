import { HttpError } from './http';
import { fetchRetry } from './net';

// SERVER ONLY. The office database: the Supabase project the office has always used.
// Every receipt is read from and saved to its `receipt` table, the same one the
// office screen works with. Accounts, PINs, staff and the audit log are in the
// app's own project (admin.ts).
//
// That table is used exactly as it is. No column is added to it:
// - the file is in `image`, as the base64 text of a PDF;
// - `id` is the id the phone made, so a repeated upload cannot make a second row;
// - `link` tells which rows came from this app (appLink below).

export interface OfficeReceipt {
  id: string;
  user: string | null;
  link: string | null;
  created_at: string | null;
  receipt_date: string | null;
  total: string | null;
  work_order: string | null;
  tenant_address: string | null;
  type: string | null;
  type_other: string | null;
  done_status: boolean | null;
}

export const OFFICE_COLUMNS = 'id,user,link,created_at,receipt_date,total,work_order,tenant_address,type,type_other,done_status';

const APP_LINK = 'https://lionrock-receipts.expo.app/receipt-management?access=';

/**
 * What the app writes in `link`. A link name sees only rows with its own app link:
 * anybody can set up a name, so a name alone must not open the receipts another
 * person with that name sent through the old website.
 */
export const appLink = (name: string) => `${APP_LINK}${encodeURIComponent(name)}`;
export const isFromApp = (link: string | null) => link?.startsWith(APP_LINK) ?? false;

/** The condition that limits a request to the receipts of one link name. */
export const ownedBy = (name: string) => `&user=eq.${encodeURIComponent(name)}&link=eq.${encodeURIComponent(appLink(name))}`;

/** One call to the office database. `path` is what follows /rest/v1/. */
async function office(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<Response> {
  const url = (process.env.OLD_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.OLD_SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) throw new HttpError('The receipt database is not configured on the server.', 503, 'not_configured');
  try {
    return await fetchRetry(`${url}/rest/v1/${path}`, {
      method: init.method ?? 'GET',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.prefer ? { Prefer: init.prefer } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    console.error('[office] not reachable', e);
    throw new HttpError('The receipt database could not be reached. Try again.', 502, 'db_unreachable');
  }
}

/** Throws a plain message for a refused or failed request. */
async function check(res: Response, message: string): Promise<void> {
  if (res.ok) return;
  const detail = (await res.text()).slice(0, 300);
  console.error('[office] request failed', res.status, detail);
  if (res.status === 401 || res.status === 403 || detail.includes('42501')) {
    throw new HttpError('The receipt database refused this. The server needs its service-role key.', 502, 'db_forbidden');
  }
  throw new HttpError(message, 502, 'db_failed');
}

export async function officeRows<T>(path: string): Promise<T[]> {
  const res = await office(path);
  await check(res, 'The receipts could not be read.');
  return (await res.json()) as T[];
}

/** Rows plus how many match in all (`count` asks for that; leave it off past the first page). */
export async function officePage<T>(path: string, count: boolean): Promise<{ rows: T[]; total: number | null }> {
  const res = await office(path, count ? { prefer: 'count=exact' } : {});
  await check(res, 'The receipts could not be read.');
  const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
  return { rows: (await res.json()) as T[], total: Number.isFinite(total) ? total : null };
}

/** Changes or deletes one receipt. A change that touched no row is an error, not a silent success. */
export async function officeWrite(method: 'PATCH' | 'DELETE', id: string, values?: Record<string, unknown>): Promise<void> {
  const res = await office(`receipt?id=eq.${encodeURIComponent(id)}&select=id`, { method, body: values, prefer: 'return=representation' });
  await check(res, 'The change could not be saved.');
  if (((await res.json()) as unknown[]).length !== 1) {
    // With a key that may only read, the database answers "0 rows changed" instead of an error.
    throw new HttpError('The receipt database did not accept the change. The server needs its service-role key.', 502, 'db_forbidden');
  }
}

/** Adds a receipt. False when there already is one with this id. */
export async function officeInsert(row: Record<string, unknown>): Promise<boolean> {
  const res = await office('receipt?select=id', { method: 'POST', body: row, prefer: 'return=representation' });
  if (res.status === 409) return false;
  await check(res, 'The receipt could not be saved to the database.');
  if (((await res.json()) as unknown[]).length !== 1) throw new HttpError('The database did not confirm the save.', 502, 'db_failed');
  return true;
}
