// Puts the receipts that the app saved in its own database into the office database,
// files included. Needed once, for the receipts sent before the app started saving
// straight into the office database. Run it yourself from apps/mobile:
//
//   node scripts/move-app-receipts.mjs         only looks, changes nothing
//   node scripts/move-app-receipts.mjs --go    adds the missing ones
//
// - It only adds rows to the office database. Nothing there is changed or deleted.
// - Nothing in the app's own database is changed either; its rows stay as they are.
// - Running it again adds nothing twice: a receipt keeps its id.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// src/server/pdf.ts is TypeScript; Node reads it with this switch.
const SWITCH = '--experimental-strip-types';
if (!process.execArgv.includes(SWITCH)) {
  const again = spawnSync(process.execPath, [SWITCH, '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(again.status ?? 1);
}
const { jpegToPdf } = await import('../src/server/pdf.ts');

const go = process.argv.includes('--go');
const APP_LINK = 'https://lionrock-receipts.expo.app/receipt-management?access='; // same as src/server/office.ts

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .map((line) => /^\s*([A-Za-z_0-9]+)\s*=\s*(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => [m[1], m[2].trim()]),
);
const setting = (name) => (process.env[name] ?? env[name] ?? '').replace(/\/+$/, '');
const app = { url: setting('SUPABASE_URL') || setting('VITE_SUPABASE_URL'), key: setting('SUPABASE_SERVICE_ROLE_KEY') };
const office = { url: setting('OLD_SUPABASE_URL'), key: setting('OLD_SUPABASE_SERVICE_ROLE_KEY') };

function stop(message) {
  console.error(`\nSTOPPED: ${message}`);
  process.exit(1);
}
if (!app.url || !app.key || !office.url || !office.key) stop('both databases must be filled in in .env.local.');
if (app.url === office.url) stop('the two databases are the same.');

/** One request, tried again when the connection drops. Adding a row twice is impossible, so repeating is safe. */
async function request(db, path, init = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(`${db.url}${path}`, {
        ...init,
        headers: { apikey: db.key, Authorization: `Bearer ${db.key}`, ...init.headers },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      if (attempt >= 6) throw e;
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

async function read(db, path) {
  const res = await request(db, path);
  if (!res.ok) stop(`a database could not be read (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const rows = await read(app, '/rest/v1/receipt?select=*&deleted_at=is.null&or=(platform.is.null,platform.neq.old-system)&order=created_at.asc&limit=1000');
const there = new Set();
for (let i = 0; i < rows.length; i += 100) {
  // An upload through the app is saved under client_uuid in the office database.
  const ids = rows.slice(i, i + 100).map((r) => r.client_uuid ?? r.id);
  for (const r of await read(office, `/rest/v1/receipt?select=id&id=in.(${ids.join(',')})`)) there.add(r.id);
}
const missing = rows.filter((r) => !there.has(r.client_uuid ?? r.id));
console.log(`Receipts in the app's own database: ${rows.length}`);
console.log(`Already in the office database:     ${rows.length - missing.length}`);
console.log(`Still to add:                       ${missing.length}`);
if (!go) {
  console.log('\nNothing was changed. Add --go to add them.');
  process.exit(0);
}

let added = 0;
const failed = [];
for (const r of missing) {
  const id = r.client_uuid ?? r.id;
  try {
    let bytes;
    if (r.storage_path) {
      const file = await request(app, `/storage/v1/object/receipts/${r.storage_path}`);
      if (!file.ok) throw new Error(`its file could not be read (${file.status})`);
      bytes = new Uint8Array(await file.arrayBuffer());
    } else {
      bytes = new Uint8Array(Buffer.from((r.image ?? '').replace(/^data:[^,]*,/i, ''), 'base64'));
    }
    if (bytes.length === 0) throw new Error('it has no file');
    const pdf = r.content_type === 'image/jpeg' ? jpegToPdf(bytes) : null;
    const name = r.file_name || r.filename || 'receipt';
    const res = await request(office, '/rest/v1/receipt?select=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({
        id,
        created_at: r.created_at,
        receipt_date: r.receipt_date || null,
        total: r.total,
        work_order: r.work_order,
        tenant_address: r.tenant_address,
        type: r.type,
        type_other: r.type_other,
        user: r.user,
        link: `${APP_LINK}${encodeURIComponent(r.user ?? '')}`,
        filename: pdf ? `${name.replace(/\.[^.]+$/, '')}.pdf` : name,
        image: Buffer.from(pdf ?? bytes).toString('base64'),
        done_status: r.done_status === true,
      }),
    });
    const answer = await res.text();
    if (res.status === 409) continue; // an earlier try arrived after all
    if (res.status === 401 || res.status === 403) {
      stop(`the office database refused the save. OLD_SUPABASE_SERVICE_ROLE_KEY must be the service_role key of that project.\n${answer.slice(0, 200)}`);
    }
    if (!res.ok || JSON.parse(answer).length !== 1) throw new Error(`it could not be saved (${res.status}): ${answer.slice(0, 160)}`);
    added += 1;
  } catch (e) {
    failed.push(`${id}: ${e.message}`);
  }
}
console.log(`\nAdded:  ${added}`);
if (failed.length > 0) console.log(`Failed: ${failed.length} (run the same command again)\n  ${failed.join('\n  ')}`);
process.exit(failed.length > 0 ? 1 : 0);
