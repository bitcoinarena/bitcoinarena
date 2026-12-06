// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1489 sm1-faucet-1 (state machine audit, SM-19 faucet book x e-cash pool, #1835 start scan, new #4451 store): with FAUCET_BOOK_DB set
// the faucet opens the SQLite store at module load and moves the JSON book aside (book.json.migrated-<ms>); the e-cash start scan (#1835/#2768)
// still reads env.FAUCET_BOOK with readFileSync - ENOENT, caught as "no book yet" - so nothing is ever put back. A faucet killed between
// takeEcash() (note renamed into taken/) and saveBook() leaves the note in taken/ with no row naming it; after the restart it stays there for good:
// a minted note neither handed out nor offered again (sats stuck in the pool). Same setup as faucet-reshelve-2768, only FAUCET_BOOK_DB added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const FED = '33'.repeat(32);

test('#1489 sm1-faucet-1: with the book in SQLite the start scan still puts back a note stranded by a kill between take and book write', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-1-')), pool = join(dir, 'pool'), taken = join(pool, FED, 'taken');
  mkdirSync(taken, { recursive: true });
  writeFileSync(join(taken, '3000000-2-stranded.json'), JSON.stringify({ msat: '3000000', ecash: 'fedimintstranded', federation: FED }));   // taken just now
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ paid: [], players: [] }));
  const port = 20000 + Math.floor(Math.random() * 9000);
  const child = spawn(process.execPath, [FAUCET], { stdio: 'ignore', env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_BOOK_DB: join(dir, 'book.sqlite'),
    FAUCET_PENDING: join(dir, 'pending.txt'), FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: '/bin/false',
    FAUCET_PAYERS: `${dir}|127.0.0.1:1`, FAUCET_ECASH_POOL: pool, FAUCET_FEEDBACK_DB: join(dir, 'fb.db') } });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://127.0.0.1:${port}/player`); up = true; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    assert.ok(up, 'faucet did not start');
    const back = existsSync(join(pool, FED, '3000000-2-stranded.json'));
    console.log('  MEASURED #1489 sm1-faucet-1:', JSON.stringify({ migrated: readdirSync(dir).filter((f) => f.startsWith('book.json')), takenLeft: readdirSync(taken), backOnShelf: back }));
    assert.equal(back, true, 'the note no book row names, taken just before the start, stays in taken/ for good (the start scan read the moved-aside JSON book)');
  } finally { child.kill(); }
});
