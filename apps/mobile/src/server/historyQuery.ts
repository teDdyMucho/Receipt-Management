import { RECEIPT_TYPES } from '@lionrock/shared';
import { HttpError } from './http';

// SERVER ONLY. Turns the filters of the History screen into a database condition.

/** Stands for "receipts without a name" in the person filter. */
export const NO_NAME = '__none__';

export interface HistoryFilters {
  type: string | null;
  search: string | null;
  person: string | null;
}

const NAMED = RECEIPT_TYPES.map((t) => t.value as string);
const MAX_SEARCH = 80;
const MAX_WORDS = 6;

/** Text inside a quoted pattern. Characters with a special meaning become "any one character". */
const safe = (text: string) => text.replace(/[%_*\\"]/g, '_');

/** 12/16/2026 or 2026-12-16 -> 2026-12-16, only for a day that exists. */
export function asDate(word: string): string | null {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(word);
  const iso = us ? `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : word;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Every word must be found somewhere: total, work order, address, name, "Other" label or date. */
function wordCondition(word: string): string {
  const pattern = `"*${safe(word)}*"`;
  const fields = ['total', 'work_order', 'tenant_address', 'user', 'type_other'].map((field) => `${field}.ilike.${pattern}`);
  // For "Other" the office keeps the label in `type` itself ("Office", "Pest control").
  fields.push(`and(type.not.in.(${NAMED.join(',')}),type.ilike.${pattern})`);
  const date = asDate(word);
  if (date) fields.push(`receipt_date.eq.${date}`);
  return `or(${fields.join(',')})`;
}

function typeCondition(type: string | null): string | null {
  if (!type || type === 'all') return null;
  // "Other" is anything but the three named types.
  if (type === 'other') return `or(type.is.null,type.not.in.(${NAMED.join(',')}))`;
  if (!NAMED.includes(type)) throw new HttpError('That type does not exist.', 400, 'bad_type');
  return `type.eq.${type}`;
}

function personCondition(person: string | null): string | null {
  const name = person?.trim();
  if (!name) return null;
  if (name === NO_NAME) return 'or(user.is.null,user.eq."")';
  return `user.ilike."${safe(name.slice(0, 120))}"`;
}

/** "" or "&and=(...)", ready to add to a request. */
export function historyCondition(filters: HistoryFilters): string {
  const words = (filters.search ?? '')
    .slice(0, MAX_SEARCH)
    .split(/\s+/)
    .map((word) => word.replace(/^\$/, ''))
    .filter(Boolean)
    .slice(0, MAX_WORDS);
  const all = [typeCondition(filters.type), personCondition(filters.person), ...words.map(wordCondition)].filter((c) => c !== null);
  return all.length > 0 ? `&and=${encodeURIComponent(`(${all.join(',')})`)}` : '';
}
