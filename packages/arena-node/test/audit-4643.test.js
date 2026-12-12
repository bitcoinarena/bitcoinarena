// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4643 (audit wf20 c0-outsider-faucet-1, gap in #4163): #4163 gave GET /player a kept copy of its totals (one book read per PLAYER_TOTALS_MS), but the
// node faucet's own public doors still read and parse the WHOLE book on every request, before any check or limit: GET /faucet (the installer's
// door) and POST /faucet, whose faucetDecide(..., readBook(), ...) parses the book even for a body of `{}` that is refused at once for having
// no address. After the #4163 fold the book still holds today's and yesterday's player rows (up to 2 x 33,333 at the caps, rows the fold never
// takes out). A stranger with no account sends 20 POST /faucet `{}` at once and every other faucet door (welcomes, reports, LNURL claims) waits.
// SAFE: a junk POST /faucet (or a GET /faucet) does not parse the whole players' book on the faucet's one thread, so 20 of them do not hold
// another door for a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, openSync, writeSync, closeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYER_DAY_CAP_SATS, PLAYER_GRANTS, DAY_MS } from '../src/faucet.js';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const PER_DAY = Math.floor(PLAYER_DAY_CAP_SATS / PLAYER_GRANTS.topup.invoiceSats);
const hex = (n, w = 64) => n.toString(16).padStart(w, '0');
const rowOf = (i, atMs) => ({ account: hex(Math.floor(i / 50)), kind: 'topup', ip: `198.51.${(i >> 8) & 255}.${i & 255}`, sats: 300, atMs, hash: hex(i + 1) });

for (const store of ['json', 'sqlite']) test(`wf20 c0-outsider-faucet-1 (${store} book): 20 junk POST /faucet do not hold the faucet's other doors (book of the two days the fold keeps)`, { timeout: 180000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf20-c0-faucet-1-'));
  const bookFile = join(dir, 'book.json');
  const now = Date.now(), fd = openSync(bookFile, 'w');
  writeSync(fd, '{\n "paid": [],\n "players": [\n');
  let n = 0;
  // yesterday (whole day at the cap) and today so far: rows foldPlayerBook keeps (d > today - 2)
  for (const d of [1, 0]) {
    const day0 = (Math.floor(now / DAY_MS) - d) * DAY_MS, span = d ? DAY_MS : Math.max(1, now - day0);
    let chunk = [];
    for (let k = 0; k < PER_DAY; k++, n++) {
      chunk.push((n ? ',\n' : '') + JSON.stringify(rowOf(n, day0 + Math.floor(k * (span / PER_DAY))), null, 1).replace(/\n/g, '\n  ').replace(/^/, '  '));
      if (chunk.length >= 2000) { writeSync(fd, chunk.join('')); chunk = []; }
    }
    if (chunk.length) writeSync(fd, chunk.join(''));
  }
  writeSync(fd, '\n ],\n "unsure": [],\n "refills": []\n}'); closeSync(fd);
  const mb = statSync(bookFile).size / 1e6;
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: bookFile, ...(store === 'sqlite' ? { FAUCET_BOOK_DB: join(dir, 'book.db') } : {}), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_COOKIE: join(dir, 'none'), FAUCET_FEEDBACK_DB: join(dir, 'fb.db'), FAUCET_FOUNDING_FILE: join(dir, 'f.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'f.json') }, stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://127.0.0.1:${port}/no-such-door`); up = true; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    assert.ok(up, 'faucet did not start');
    await new Promise((ok) => setTimeout(ok, 3000));   // the start fold has run (nothing to fold: both days are kept)
    const junk = await (await fetch(`http://127.0.0.1:${port}/faucet`, { method: 'POST', body: '{}' })).json();
    assert.equal(junk.ok, false, 'a POST with no address is refused');
    const totals = await (await fetch(`http://127.0.0.1:${port}/player`)).json();
    assert.equal(totals.returning.today.grants + 0 >= 0 && totals.returning.grants, n, 'the book (all rows kept) is what the faucet reads');
    // kanban #4643: 60 junk POSTs and 20 GET /faucet (the installer's door) at once - a fast machine parsed 20 in ~550 ms, so 60 + 20 to be sure
    const posts = [...Array.from({ length: 60 }, () => fetch(`http://127.0.0.1:${port}/faucet`, { method: 'POST', body: '{}' }).then((r) => r.text()).catch(() => null)),
      ...Array.from({ length: 20 }, () => fetch(`http://127.0.0.1:${port}/faucet`).then((r) => r.text()).catch(() => null))];
    await new Promise((ok) => setTimeout(ok, 50));
    const t0 = Date.now();
    await fetch(`http://127.0.0.1:${port}/no-such-door`).then((r) => r.text());
    const heldMs = Date.now() - t0;
    await Promise.all(posts);
    console.log(`  MEASURED wf20 c0-outsider-faucet-1 (${store}): book ${mb.toFixed(1)} MB, ${n} kept player rows (2 days at the cap); after 60 POST /faucet '{}' + 20 GET /faucet another door answered after ${heldMs} ms (refusal: ${JSON.stringify(junk)})`);
    assert.ok(heldMs < 1000, `60 junk POST /faucet (refused: no address) and 20 GET /faucet held every other faucet door ${heldMs} ms - each parsed the whole ${mb.toFixed(1)} MB book first (gap in #4163)`);
  } finally { child.kill(); }
});
