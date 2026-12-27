// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6994: a seat with too many asks waiting answers 503. The seat that pulls its page checks then asks again a few seconds later, twice at most, and not only with
// its next clock. Over server.js's own pagePull.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, pathHashOf, RESULT } from '../../arena-client/src/page-check.js';
import { createPageCheckBook } from '../src/page-checks.js';
import { timed } from '../src/slow.js';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const pagePull = async () => {'), body = src.slice(from, src.indexOf('\n  };\n', from) + 5);
const make = new Function('censusSeatsOf', 'pagePulled', 'fetch', 'jsonUpTo', 'PEER_LISTING_BYTES', 'timed', 'pageBook', 'shuttingDown', 'setTimeout', `${body}\nreturn pagePull;`);

const secret = new Uint8Array(32).fill(3), checker = schnorr.getPublicKey(secret);
const check = Buffer.from(encodePageCheck({ subject: new Uint8Array(32).fill(9), checker, bundle: new Uint8Array(32).fill(0xaa), result: RESULT.MATCH, pathHash: pathHashOf('verify.html'),
  bodyHash: new Uint8Array(32).fill(0xbb), atMs: Date.now() - 60000 }, secret)).toString('hex');

/** One pull from one seat that answers `statuses` in turn (the last one from then on): how often it was asked, the waits between, and what the book holds. */
async function pull(statuses) {
  const book = createPageCheckBook({ db: new DatabaseSync(':memory:'), isCensusNode: () => true }), pagePulled = new Map(), waits = [];
  let asked = 0;
  const fetcher = async () => { const status = statuses[Math.min(asked++, statuses.length - 1)]; return { status, ok: status === 200, json: async () => ({ checks: [{ check }] }) }; };
  const wait = (fn, ms) => { waits.push(ms); queueMicrotask(fn); return { unref() {} }; };
  await make(() => [{ node: 'n', base: 'https://s.example' }], pagePulled, fetcher, async (r) => r.json(), 1 << 20, timed, book, false, wait)();
  return { asked, waits, held: book.since(0).length };
}

test('#6994 turned away once: asked again after a few seconds, and its checks are taken', async () => {
  assert.deepEqual(await pull([503, 200]), { asked: 2, waits: [4000], held: 1 });
});

test('#6994 turned away every time: asked three times in all, then left to the next clock', async () => {
  assert.deepEqual(await pull([503]), { asked: 3, waits: [4000, 8000], held: 0 });
});

test('#6994 another answer is not asked again', async () => {
  assert.deepEqual(await pull([404]), { asked: 1, waits: [], held: 0 });
  assert.deepEqual(await pull([200]), { asked: 1, waits: [], held: 1 });
});
