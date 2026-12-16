import { NO_NAME, historyCondition, type HistoryFilters } from './historyQuery';
import { HttpError } from './http';
import { OFFICE_COLUMNS, isFromApp, officePage, officeRows, ownedBy, type OfficeReceipt } from './office';
import type { SessionUser } from './session';

// SERVER ONLY. Reading receipts from the office database.
// A link name sees only what it sent through this app. Staff see everyone's.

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
  /** Marked Done (archived) by the office. */
  done_status?: boolean | null;
}

const PAGE = 200;

function toApp(row: OfficeReceipt): RemoteReceipt {
  const fromApp = isFromApp(row.link);
  return {
    id: row.id,
    client_uuid: fromApp ? row.id : null,
    user: row.user,
    created_at: row.created_at ?? '',
    receipt_date: row.receipt_date,
    total: row.total?.replace(/^\s*\$\s*/, '').trim() || null,
    work_order: row.work_order,
    tenant_address: row.tenant_address,
    type: row.type,
    type_other: row.type_other,
    // Sent with "Later" in the app and never completed. The office table has no mark for it.
    details_confirmed: fromApp && !(row.receipt_date && row.total && row.tenant_address) ? false : null,
    content_type: null,
    done_status: row.done_status,
  };
}

/** For app versions before 2.1.0: the newest receipts, without pages. */
export async function listReceipts(user: SessionUser, person?: string | null): Promise<{ receipts: RemoteReceipt[]; people: [] }> {
  // The name comes from the signed token. A link name cannot ask for anyone else.
  const only = person?.trim();
  const filter = user.kind === 'access' ? ownedBy(user.name) : only ? `&user=eq.${encodeURIComponent(only)}` : '';
  const found = await officeRows<OfficeReceipt>(`receipt?select=${OFFICE_COLUMNS}${filter}&order=created_at.desc.nullslast,id.desc&limit=${PAGE}`);
  return { receipts: found.map(toApp), people: [] };
}

export interface HistoryPage {
  receipts: RemoteReceipt[];
  /** How many receipts match in all, on the first page only. */
  total: number | null;
  /** Send this back to get the next page; null when there is nothing more. */
  next: string | null;
}

const HISTORY_PAGE = 100;

/** One page of History, newest first. A link name gets its own receipts, staff everyone's. */
export async function historyPage(user: SessionUser, query: HistoryFilters & { cursor: string | null }): Promise<HistoryPage> {
  const cursor = query.cursor ?? '0';
  if (!/^\d{1,7}$/.test(cursor)) throw new HttpError('That page does not exist.', 400, 'bad_cursor');
  const offset = Number(cursor);
  // A link name only has its own receipts, so a person filter means nothing there.
  const condition = historyCondition(user.kind === 'staff' ? query : { ...query, person: null });
  const owner = user.kind === 'access' ? ownedBy(user.name) : '';
  const { rows, total } = await officePage<OfficeReceipt>(
    `receipt?select=${OFFICE_COLUMNS}${owner}${condition}&order=created_at.desc.nullslast,id.desc&offset=${offset}&limit=${HISTORY_PAGE}`,
    // Counted on the first page only: with a count, asking past the end is an error (416).
    offset === 0,
  );
  return { receipts: rows.map(toApp), total, next: rows.length === HISTORY_PAGE ? String(offset + HISTORY_PAGE) : null };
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
  const readPage = (offset: number) => officePage<{ user: string | null }>(`receipt?select=user&order=id&offset=${offset}&limit=${PAGE_ROWS}`, offset === 0);
  const first = await readPage(0);
  const offsets: number[] = [];
  for (let at = PAGE_ROWS; at < (first.total ?? 0); at += PAGE_ROWS) offsets.push(at);
  const rest = await Promise.all(offsets.map(readPage));

  const people = new Map<string, HistoryPerson>();
  for (const { user } of [first, ...rest].flatMap((p) => p.rows)) {
    const name = user?.trim() ?? '';
    const id = name.toLowerCase();
    const person = people.get(id) ?? { key: name || NO_NAME, name: name || 'No name', receipts: 0 };
    person.receipts += 1;
    people.set(id, person);
  }
  // By name, with "No name" at the end.
  return { people: [...people.values()].sort((a, b) => Number(a.key === NO_NAME) - Number(b.key === NO_NAME) || a.name.localeCompare(b.name)) };
}
