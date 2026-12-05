// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4451 (ruling #4442 item 5): the faucet's book in SQLite - a save writes only the rows that changed, the fold's archive is a table
// written with the folded book, and a faucet started with FAUCET_BOOK_DB takes the JSON book once and moves the file aside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFaucetBookStore } from '../src/faucet-book-store.js';
import { DAY_MS } from '../src/faucet.js';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const hex = (n) => n.toString(16).padStart(64, '0');

test('#4451 a save writes the changed rows only; the book reads back as saved', () => {
  const st = openFaucetBookStore(':memory:');
  const b = st.read();
  assert.deepEqual(b, { paid: [] });
  b.players = Array.from({ length: 1000 }, (_, i) => ({ account: hex(i), kind: 'topup', sats: 300, atMs: i, hash: hex(i + 1) }));
  b.welcomed = [hex(7)];
  st.save(b);
  const changes = () => Number(st.db.prepare('SELECT total_changes() AS n').get().n);
  const b2 = st.read(); const before = changes();
  b2.players.push({ account: hex(5000), kind: 'welcome', sats: 1000, atMs: 5000, hash: hex(5001), pending: true });
  st.save(b2);
  assert.equal(changes() - before, 1, 'one grant, one row written');
  const b3 = st.read(); const mine = b3.players.find((r) => r.hash === hex(5001)); delete mine.pending;
  b3.players = b3.players.filter((r) => r.hash !== hex(1));
  const before3 = changes(); st.save(b3);
  assert.equal(changes() - before3, 3, 'a settled row (out, in) and a removed one');
  const b4 = st.read();
  assert.equal(b4.players.length, 1000); assert.deepEqual(b4.welcomed, [hex(7)]);
  assert.equal(b4.players.find((r) => r.hash === hex(5001)).pending, undefined);
  st.save(st.read(), { archive: new Map([['2026-12-01', [{ a: 1 }, { a: 2 }]]]) });
  assert.deepEqual(st.archived('2026-12-01'), [{ a: 1 }, { a: 2 }]);
});

test('#4451 the faucet with FAUCET_BOOK_DB takes the JSON book once, folds it into the store and answers the same totals', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faucet-4451-'));
  const bookFile = join(dir, 'book.json'), dbFile = join(dir, 'book.sqlite');
  const old = (Math.floor(Date.now() / DAY_MS) - 5) * DAY_MS;
  const players = Array.from({ length: 40 }, (_, i) => ({ account: hex(i), kind: i < 10 ? 'welcome' : 'topup', ip: `198.51.100.${i}`, sats: i < 10 ? 1000 : 300, atMs: old + i, hash: hex(i + 1) }));
  players.push({ account: hex(99), kind: 'topup', ip: '198.51.100.99', sats: 300, atMs: Date.now() - 60000, hash: hex(100) });
  writeFileSync(bookFile, JSON.stringify({ paid: [], players, unsure: [], refills: [] }, null, 1));
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: bookFile, FAUCET_BOOK_DB: dbFile, FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_COOKIE: join(dir, 'none'), FAUCET_FEEDBACK_DB: join(dir, 'fb.db'), FAUCET_FOUNDING_FILE: join(dir, 'f.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'f.json') }, stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://127.0.0.1:${port}/no-such-door`); up = true; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    assert.ok(up, 'faucet did not start');
    let st = null;
    for (let i = 0; i < 50; i++) { st = openFaucetBookStore(dbFile); if (st.read().players.length === 1) break; st.close(); st = null; await new Promise((ok) => setTimeout(ok, 100)); }
    assert.ok(st, 'the store holds today\'s row only after the fold');
    const book = st.read();
    assert.equal(book.welcomed.length, 10, 'welcome-once kept');
    const day = new Date(old).toISOString().slice(0, 10);
    assert.equal(st.archived(day).length, 40, 'the folded rows are in the archive table');
    assert.equal(existsSync(bookFile), false); assert.ok(readdirSync(dir).some((f) => f.startsWith('book.json.migrated-')), 'the JSON book moved aside, not removed');
    const got = await (await fetch(`http://127.0.0.1:${port}/player`)).json();
    assert.equal(got.returning.grants, 31, 'the totals: 30 folded top-ups + today\'s');
    st.close();
  } finally { child.kill(); }
});
