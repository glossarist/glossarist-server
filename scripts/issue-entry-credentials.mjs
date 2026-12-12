#!/usr/bin/env node
// Issue the register's entry credential for every entry of a register (#48
// §4). One POST per entry through the production worker; the credential is
// signed over the register's own facts (designations, status, sources,
// content hash, build id). Re-running is safe: each run records a fresh
// attestation; verification reads the latest per item.
//
//   node scripts/issue-entry-credentials.mjs --register viml-2022[,vim-2012]
//        [--via https://vocab.oimlsmart.org] [--token <admin>] [--dry-run]
//
// The admin token is read from .dev.vars (ADMIN_TOKEN) when not passed.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const via = (opt('via') ?? '').replace(/\/$/, '');
if (!via) { console.error('--via <worker url> is required'); process.exit(2); }
const registers = (opt('register') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (!registers.length) { console.error('--register <id[,id]> is required'); process.exit(2); }
const dry = args.includes('--dry-run');

let token = opt('token');
if (!token) {
  try {
    token = readFileSync('.dev.vars', 'utf8').split('\n').find((l) => l.startsWith('ADMIN_TOKEN='))?.split('=')[1]?.trim().replace(/^"|"$/g, '');
  } catch { /* none */ }
}
if (!token && !dry) { console.error('an admin token is required (--token or ADMIN_TOKEN in .dev.vars)'); process.exit(1); }

const headers = { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };

for (const register of registers) {
  // Page the listing (limit is capped at 200) and collect every entry uuid.
  const ids = [];
  let cursor = null;
  do {
    const url = new URL(`${via}/v1/registers/${encodeURIComponent(register)}/concepts`);
    url.searchParams.set('limit', '200');
    if (cursor) url.searchParams.set('cursor', cursor);
    const list = await fetch(url, { headers });
    if (!list.ok) { console.error(`${register}: listing failed — HTTP ${list.status}: ${(await list.text()).slice(0, 160)}`); process.exit(1); }
    const body = await list.json();
    for (const c of body.concepts ?? []) if (c.uuid) ids.push(c.uuid);
    cursor = body.next_cursor ?? null;
  } while (cursor);
  console.log(`${register}: ${ids.length} entries`);
  if (dry) continue;

  let ok = 0, invalid = 0, failed = 0;
  for (const uuid of ids) {
    const res = await fetch(`${via}/v1/registers/${encodeURIComponent(register)}/credentials/entry`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ uuid }),
    });
    if (!res.ok) { failed++; continue; }
    const out = await res.json();
    if (out.verification?.valid) ok++; else { invalid++; console.error(`  ${uuid}: issued but verification ${JSON.stringify(out.verification).slice(0, 120)}`); }
  }
  console.log(`${register}: ${ok} issued and verified, ${invalid} issued-but-invalid, ${failed} failed`);
  if (failed) process.exit(1);
}
