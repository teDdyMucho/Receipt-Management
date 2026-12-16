import { rows, supabase, supabaseUrl } from './admin';
import { NO_NAME, historyCondition, type HistoryFilters } from './historyQuery';
import { HttpError } from './http';
import type { SessionUser } from './session';

// SERVER ONLY. Reading receipts back from the database.
// A link name sees only its own receipts. Staff see everyone's.

export interface RemoteReceipt {
  id: string;
  client_uuid: string | null;
  user: string | null;
  created_at: string;
  receipt_date: string | null;
  total: string | null;
  work_order: string | null;
  tenant_address: string | null;
  type: string | null;
  type_other: string | null;
  details_confirmed: boolean | null;
  content_type: string | null;
  /** Marked Done (archived) in the old system. */
  done_status?: boolean | null;
}

export interface Person {
  name: string;
  receipts: number;
  profile_image: string | null;
}

const COLUMNS = 'id,client_uuid,user,created_at,receipt_date,total,work_order,tenant_address,type,type_other,details_confirmed,content_type,done_status';
/**
 * Receipts copied from the old system carry platform = 'old-system' (scripts/copy-old-receipts.mjs).
 * They are for staff only: anybody can set up a link name, so a name must not open the
 * old receipts of the person it belongs to.
 */
const NOT_COPIED = '&or=(platform.is.null,platform.neq.old-system)';
const PAGE = 200;
const eq = (value: string) => `eq.${encodeURIComponent(value)}`;

export async function listReceipts(user: SessionUser, person?: string | null): Promise<{ receipts: RemoteReceipt[]; people: Person[] }> {
  // The name comes from the signed token. A link name cannot ask for anyone else.
  const only = user.kind === 'access' ? user.name : person?.trim() || null;
  const filter = (only ? `&user=${eq(only)}` : '') + (user.kind === 'access' ? NOT_COPIED : '');
  // Receipts deleted in the app keep their row (deleted_at is set) but are never listed.
  const receipts = await rows<RemoteReceipt>(`/rest/v1/receipt?select=${COLUMNS}${filter}&deleted_at=is.null&order=created_at.desc&limit=${PAGE}`);
  return { receipts, people: user.kind === 'staff' ? await listPeople() : [] };
}

export interface HistoryPage {
  receipts: RemoteReceipt[];
  /** How many receipts match in all, on the first page only. */
  total: number | null;
  /** Send this back to get the next page; null when there is nothing more. */
  next: string | null;
}

const HISTORY_PAGE = 100;

/** "0-99/1234" -> 1234 */
function totalFrom(res: Response): number | null {
  const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
  return Number.isFinite(total) ? total : null;
}

/** One page of History, newest first. A link name gets its own receipts, staff everyone's. */
export async function historyPage(user: SessionUser, query: HistoryFilters & { cursor: string | null }): Promise<HistoryPage> {
  const cursor = query.cursor ?? '0';
  if (!/^\d{1,7}$/.test(cursor)) throw new HttpError('That page does not exist.', 400, 'bad_cursor');
  const offset = Number(cursor);
  // A link name only has its own receipts, so a person filter means nothing there.
  const condition = historyCondition(user.kind === 'staff' ? query : { ...query, person: null });
  const page = (receipts: RemoteReceipt[], total: number | null): HistoryPage => ({
    receipts,
    total,
    next: receipts.length === HISTORY_PAGE ? String(offset + HISTORY_PAGE) : null,
  });

  const owner = user.kind === 'access' ? `&user=${eq(user.name)}${NOT_COPIED}` : '';
  const res = await supabase(
    `/rest/v1/receipt?select=${COLUMNS}${owner}${condition}&deleted_at=is.null&order=created_at.desc,id.desc&offset=${offset}&limit=${HISTORY_PAGE}`,
    // Counted on the first page only: with a count, asking past the end is an error (416).
    offset === 0 ? { prefer: 'count=exact' } : {},
  );
  if (!res.ok) {
    console.error('[history] read failed', res.status, (await res.text()).slice(0, 300));
    throw new HttpError('The database could not be read.', 502, 'db_failed');
  }
  return page((await res.json()) as RemoteReceipt[], totalFrom(res));
}

export interface HistoryPerson {
  /** What the app sends back to filter on this person. */
  key: string;
  name: string;
  receipts: number;
}

/** Everyone who has receipts, with how many. */
export async function historyPeople(): Promise<{ people: HistoryPerson[] }> {
  // The database hands out at most 1,000 rows at a time, so the names are read in pages.
  const PAGE_ROWS = 1000;
  const readPage = async (offset: number): Promise<{ users: (string | null)[]; total: number | null }> => {
    const res = await supabase(`/rest/v1/receipt?select=user&deleted_at=is.null&order=id&offset=${offset}&limit=${PAGE_ROWS}`, offset === 0 ? { prefer: 'count=exact' } : {});
    if (!res.ok) throw new HttpError('The database could not be read.', 502, 'db_failed');
    return { users: ((await res.json()) as { user: string | null }[]).map((r) => r.user), total: totalFrom(res) };
  };
  const first = await readPage(0);
  const offsets: number[] = [];
  for (let at = PAGE_ROWS; at < (first.total ?? 0); at += PAGE_ROWS) offsets.push(at);
  const rest = await Promise.all(offsets.map(readPage));

  const people = new Map<string, HistoryPerson>();
  for (const user of [first, ...rest].flatMap((p) => p.users)) {
    const name = user?.trim() ?? '';
    const id = name.toLowerCase();
    const person = people.get(id) ?? { key: name || NO_NAME, name: name || 'No name', receipts: 0 };
    person.receipts += 1;
    people.set(id, person);
  }
  // By name, with "No name" at the end.
  return { people: [...people.values()].sort((a, b) => Number(a.key === NO_NAME) - Number(b.key === NO_NAME) || a.name.localeCompare(b.name)) };
}

/** Everyone who uses the app: each link name with a PIN, plus anyone who has a receipt. */
async function listPeople(): Promise<Person[]> {
  const [accounts, owners] = await Promise.all([
    rows<{ link_name: string; profile_image: string | null }>('/rest/v1/receipt_link_accounts?select=link_name,profile_image&order=link_name.asc'),
    rows<{ user: string | null }>('/rest/v1/receipt?select=user&deleted_at=is.null&limit=10000'),
  ]);
  const people = new Map<string, Person>();
  for (const a of accounts) people.set(a.link_name.toLowerCase(), { name: a.link_name, receipts: 0, profile_image: a.profile_image });
  for (const o of owners) {
    const name = o.user?.trim();
    if (!name) continue;
    const person = people.get(name.toLowerCase()) ?? { name, receipts: 0, profile_image: null };
    person.receipts += 1;
    people.set(name.toLowerCase(), person);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A link to the receipt file that works for five minutes. */
export async function receiptFileUrl(user: SessionUser, id: string | null): Promise<{ url: string; content_type: string | null }> {
  if (!id || !/^[0-9a-f-]{8,40}$/i.test(id)) throw new HttpError('Receipt not found.', 404, 'not_found');
  const receipt = (await rows<{ user: string | null; storage_path: string | null; image: string | null; content_type: string | null }>(
    `/rest/v1/receipt?id=${eq(id)}&deleted_at=is.null${user.kind === 'access' ? NOT_COPIED : ''}&select=user,storage_path,image,content_type`,
  ))[0];
  const mine = user.kind === 'staff' || receipt?.user === user.name;
  if (!receipt || !mine) throw new HttpError('Receipt not found.', 404, 'not_found');

  if (!receipt.storage_path) {
    // Older rows keep the file in the `image` column as a data URL.
    if (receipt.image) return { url: receipt.image, content_type: receipt.content_type };
    throw new HttpError('This receipt has no file.', 404, 'no_file');
  }
  const res = await supabase(`/storage/v1/object/sign/receipts/${receipt.storage_path}`, { method: 'POST', body: { expiresIn: 300 } });
  const signed = res.ok ? ((await res.json()) as { signedURL?: string }).signedURL : null;
  if (!signed) throw new HttpError('The file could not be opened.', 502, 'storage_failed');
  return { url: `${supabaseUrl()}/storage/v1${signed}`, content_type: receipt.content_type };
}
