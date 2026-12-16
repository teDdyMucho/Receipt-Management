// Copies the receipts of the OLD Supabase project into the new one, files included.
// Run it yourself from apps/mobile:
//
//   node scripts/copy-old-receipts.mjs              only looks, changes nothing
//   node scripts/copy-old-receipts.mjs --go --limit 20    copies 20, to try it out
//   node scripts/copy-old-receipts.mjs --go         copies everything that is not there yet
//
// - The old project is only read. Nothing there is changed or deleted.
// - It can be stopped and run again: receipts that are already in the new project
//   are skipped, so nothing is doubled and no edit made in the new app is undone.
// - Copied rows keep their id and upload date and get platform = 'old-system'.
//   The server uses that mark to keep them away from link names (staff only).
// To undo a copy, see "Undo" in CHANGES.md, decision 24.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const MARK = 'old-system';
const PARALLEL = 4;
const HOSTED = 'https://lionrock-receipts.expo.app';

const go = process.argv.includes('--go');
const limitAt = process.argv.indexOf('--limit');
const limit = limitAt > 0 ? Number(process.argv[limitAt + 1]) : Infinity;
if (Number.isNaN(limit) || limit < 1) stop('--limit needs a number, for example --limit 20');

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .map((line) => /^\s*([A-Za-z_0-9]+)\s*=\s*(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => [m[1], m[2].trim()]),
);
const setting = (name) => (process.env[name] ?? env[name] ?? '').replace(/\/+$/, '');
const oldDb = { url: setting('OLD_SUPABASE_URL'), key: setting('OLD_SUPABASE_SERVICE_ROLE_KEY') || setting('OLD_SUPABASE_ANON_KEY') };
const newDb = { url: setting('SUPABASE_URL') || setting('VITE_SUPABASE_URL'), key: setting('SUPABASE_SERVICE_ROLE_KEY') };
const server = setting('COPY_CHECK_SERVER') || HOSTED;

function stop(message) {
  console.error(`\nSTOPPED: ${message}`);
  process.exit(1);
}

/** One request, tried again when the connection drops or the server is busy. Every request here is safe to repeat. */
async function request(db, path, init = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(`${db.url}${path}`, {
        ...init,
        headers: { apikey: db.key, Authorization: `Bearer ${db.key}`, ...init.headers },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status < 500 && res.status !== 429) return res;
      if (attempt >= 6) return res;
    } catch (e) {
      if (attempt >= 6) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
  }
}

async function readAll(db, columns, filter = '') {
  const all = [];
  for (;;) {
    const after = all.length > 0 ? `&id=gt.${all[all.length - 1].id}` : '';
    const res = await request(db, `/rest/v1/receipt?select=${columns}${filter}${after}&order=id.asc&limit=1000`);
    if (!res.ok) stop(`a database could not be read (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const page = await res.json();
    if (page.length === 0) return all;
    all.push(...page);
  }
}

/** The file in the old `image` column, as bytes. Null when it is not a file we know. */
function fileFrom(value) {
  let text = (value ?? '').trim();
  let bytes = null;
  if (text.startsWith('\\x')) {
    bytes = Buffer.from(text.slice(2), 'hex');
    if (!kindOf(bytes)) {
      text = bytes.toString('latin1').trim();
      bytes = null;
    }
  }
  bytes ??= Buffer.from(text.replace(/^data:[^,]*,/i, ''), 'base64');
  const kind = kindOf(bytes);
  return kind ? { bytes, ...kind } : null;
}

function kindOf(bytes) {
  const start = bytes.subarray(0, 4).toString('latin1');
  if (start === '%PDF') return { type: 'application/pdf', ext: 'pdf' };
  if (start.startsWith('\xff\xd8\xff')) return { type: 'image/jpeg', ext: 'jpg' };
  if (start === '\x89PNG') return { type: 'image/png', ext: 'png' };
  return null;
}

const blank = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function copyOne(old) {
  const res = await request(oldDb, `/rest/v1/receipt?id=eq.${old.id}&select=image`);
  if (!res.ok) throw new Error(`the old file could not be read (${res.status})`);
  const file = fileFrom((await res.json())[0]?.image);
  if (!file) throw new Error('the old file is missing or not a PDF, JPEG or PNG');

  // The file first, then the row: a row never points at a file that is not there.
  const when = new Date(old.created_at ?? 0);
  const path = `${when.getUTCFullYear()}/${String(when.getUTCMonth() + 1).padStart(2, '0')}/old-${old.id}.${file.ext}`;
  const upload = await request(newDb, `/storage/v1/object/receipts/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type, 'x-upsert': 'true' },
    body: file.bytes,
  });
  if (!upload.ok) throw new Error(`the file could not be stored (${upload.status}): ${(await upload.text()).slice(0, 160)}`);

  const checksum = sha256(file.bytes);
  const row = {
    id: old.id,
    created_at: old.created_at ?? undefined,
    receipt_date: blank(old.receipt_date),
    total: blank(blank(old.total)?.replace(/^\$/, '')),
    work_order: blank(old.work_order),
    tenant_address: blank(old.tenant_address),
    type: blank(old.type),
    type_other: blank(old.type_other),
    link: blank(old.link),
    user: blank(old.user),
    filename: blank(old.filename),
    file_name: blank(old.filename),
    done_status: old.done_status === true,
    content_type: file.type,
    file_size: file.bytes.length,
    checksum_sha256: checksum,
    storage_path: path,
    platform: MARK,
    sync_status: 'synced',
    details_confirmed: true,
  };
  // "ignore-duplicates": a receipt that is already there is left exactly as it is.
  const insert = await request(newDb, '/rest/v1/receipt?on_conflict=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify(row),
  });
  if (!insert.ok) throw new Error(`the row could not be saved (${insert.status}): ${(await insert.text()).slice(0, 160)}`);
  return { path, checksum, size: file.bytes.length };
}

// --- Checks before anything is written -------------------------------------
if (!oldDb.url || !oldDb.key) stop('OLD_SUPABASE_URL and OLD_SUPABASE_SERVICE_ROLE_KEY are not filled in in .env.local.');
if (!newDb.url || !newDb.key) stop('the new Supabase project is not filled in in .env.local.');
if (oldDb.url === newDb.url) stop('the old and the new project are the same.');

console.log('Reading both databases...');
const old = await readAll(oldDb, 'id,created_at,receipt_date,total,work_order,tenant_address,type,type_other,link,user,filename,done_status');
const there = new Set((await readAll(newDb, 'id')).map((r) => r.id));
// Newest first, so the receipts people still look for arrive first.
const missing = old.filter((r) => !there.has(r.id)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
console.log(`Old receipts:            ${old.length}`);
console.log(`Already in the new one:  ${old.length - missing.length}`);
console.log(`Still to copy:           ${missing.length}`);

if (!go) {
  console.log('\nNothing was changed. Add --go --limit 20 to try with 20 receipts, or --go to copy everything.');
  process.exit(0);
}
if (missing.length === 0) {
  console.log('\nEverything is already copied.');
  process.exit(0);
}

// The server that is live now must know the "old-system" mark. An older one would show
// a person's old receipts to anybody who sets up a link with the same name.
const live = await fetch(`${server}/api/receipts/people`, { headers: { 'X-App-Key': setting('EXPO_PUBLIC_APP_KEY') } }).catch(() => null);
if (live?.status !== 401) stop(`the new server version is not live yet at ${server}. Deploy it first, then run this again.`);

// --- Copy ------------------------------------------------------------------
const todo = missing.slice(0, limit);
const copied = [];
const failed = [];
let inRow = 0;
const queue = [...todo];
const started = Date.now();
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        copied.push(await copyOne(next));
        inRow = 0;
      } catch (e) {
        failed.push({ id: next.id, why: e.message });
        inRow += 1;
        // Ten failures one after another is not one bad receipt (full storage, wrong key...).
        if (inRow >= 10) queue.length = 0;
      }
      const done = copied.length + failed.length;
      if (done % 50 === 0 || done === todo.length) {
        const left = Math.round((((Date.now() - started) / done) * (todo.length - done)) / 60_000);
        console.log(`${done} of ${todo.length}${failed.length ? ` (${failed.length} failed)` : ''}${left > 0 ? `, about ${left} min left` : ''}`);
      }
    }
  }),
);

// --- Check the result: read some files back and compare them byte for byte ---
const sample = copied.filter((_, i) => i % Math.max(1, Math.floor(copied.length / 20)) === 0).slice(0, 20);
let same = 0;
for (const file of sample) {
  const res = await request(newDb, `/storage/v1/object/receipts/${file.path}`);
  if (res.ok && sha256(Buffer.from(await res.arrayBuffer())) === file.checksum) same += 1;
}
console.log(`\nCopied:  ${copied.length} receipts, ${(copied.reduce((sum, f) => sum + f.size, 0) / 1024 ** 2).toFixed(1)} MB`);
console.log(`Checked: ${same} of ${sample.length} files read back and identical`);
if (inRow >= 10) console.log('Stopped early: ten receipts in a row failed.');
if (failed.length > 0) {
  console.log(`Failed:  ${failed.length} (run the same command again to retry them)`);
  for (const f of failed.slice(0, 10)) console.log(`  ${f.id}: ${f.why}`);
}
process.exit(failed.length > 0 || same !== sample.length ? 1 : 0);
