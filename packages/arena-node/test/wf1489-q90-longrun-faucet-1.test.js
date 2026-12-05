// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-longrun-faucet-1 (LONG-RUNNING STATE): the players' faucet keeps every welcome and every top-up ever paid as one row of
// book.players in ONE JSON file (FAUCET_BOOK), never trimmed. Every public GET /player (the totals, no account, no limit, no cache) and every
// grant reads and JSON.parses the whole file synchronously, every grant rewrites it whole. A stranger takes top-ups at the caps (accounts are
// free, the invoice is his own: he loses nothing) - up to PLAYER_DAY_CAP_SATS / 300 = 33,333 rows a day. After days the book is tens of MB and
// a handful of GET /player hold the faucet's event loop for seconds (every other door - welcomes, the installer, reports, LNURL claims - waits);
// after ~2 months the book is past V8's longest string, readBook()/saveBook() throw and every faucet door that books is closed for good.
// SAFE: the faucet's state does not grow with history in what a public GET parses, and the file stays writable after a year at the caps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, openSync, writeSync, closeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYER_DAY_CAP_SATS, PLAYER_GRANTS, DAY_MS } from '../src/faucet.js';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const PER_DAY = Math.floor(PLAYER_DAY_CAP_SATS / PLAYER_GRANTS.topup.invoiceSats);   // 33,333 top-ups a day at the day cap
const hex = (n, w = 64) => n.toString(16).padStart(w, '0');
const rowOf = (i, atMs) => ({ account: hex(Math.floor(i / 50)), kind: 'topup', ip: `198.51.${(i >> 8) & 255}.${i & 255}`, sats: 300, atMs, hash: hex(i + 1) });

test('q90-longrun-faucet-1: after 10 days of top-ups at the caps, 20 public GET /player do not hold the faucet\'s other doors for seconds', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q90-lr-faucet-'));
  const bookFile = join(dir, 'book.json');
  // the book as the faucet writes it (saveBook: JSON.stringify(b, null, 1)), five past days at the cap
  const days = 10, now = Date.now(), fd = openSync(bookFile, 'w');
  writeSync(fd, '{\n "paid": [],\n "players": [\n');
  let n = 0;
  for (let d = days; d >= 1; d--) {
    const day0 = (Math.floor(now / DAY_MS) - d) * DAY_MS; let chunk = [];
    for (let k = 0; k < PER_DAY; k++, n++) {
      chunk.push((n ? ',\n' : '') + JSON.stringify(rowOf(n, day0 + Math.floor(k * (DAY_MS / PER_DAY))), null, 1).replace(/\n/g, '\n  ').replace(/^/, '  '));
      if (chunk.length >= 2000) { writeSync(fd, chunk.join('')); chunk = []; }
    }
    if (chunk.length) writeSync(fd, chunk.join(''));
  }
  writeSync(fd, '\n ],\n "unsure": [],\n "refills": []\n}'); closeSync(fd);
  const mb = statSync(bookFile).size / 1e6;
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: bookFile, FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_COOKIE: join(dir, 'none'), FAUCET_FEEDBACK_DB: join(dir, 'fb.db'), FAUCET_FOUNDING_FILE: join(dir, 'f.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'f.json') }, stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://127.0.0.1:${port}/no-such-door`); up = true; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    assert.ok(up, 'faucet did not start');
    const one = await (await fetch(`http://127.0.0.1:${port}/player`)).json();
    assert.equal(one.returning.grants, n, 'the totals read the whole book');
    // a stranger's 20 GET /player at once, and an unrelated door asked right after them
    const gets = Array.from({ length: 20 }, () => fetch(`http://127.0.0.1:${port}/player`).then((r) => r.text()).catch(() => null));
    await new Promise((ok) => setTimeout(ok, 50));
    const t0 = Date.now();
    await fetch(`http://127.0.0.1:${port}/no-such-door`).then((r) => r.text());
    const heldMs = Date.now() - t0;
    await Promise.all(gets);
    console.log(`book ${mb.toFixed(1)} MB, ${n} rows after ${days} days at the cap; another door answered after ${heldMs} ms`);
    assert.ok(heldMs < 1000, `20 public GET /player held every other faucet door ${heldMs} ms (book ${mb.toFixed(1)} MB after ${days} days of top-ups at the caps)`);
  } finally { child.kill(); }
});

// (the finder's second case, the book's growth past V8's longest string after ~61 days at the caps, needs a ruling on folding past rows:
// kanban #4163 comment / its follow-up card; it measured the test's own row format, not the faucet)
