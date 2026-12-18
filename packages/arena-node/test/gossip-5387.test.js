// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5387 (audit #1489 r41-gossip-1): a census poster's ask for PRESENTs (server.js postingLessAbsent `ask`) pushed every asked
// seat's GET /presence answer into one list and kept only its first 4,096 rows (no de-dup, no share per seat). ONE seat answering
// 4,096 junk or repeated rows pushed every PRESENT the candidate holds at its own door out of the list: it was claimed absent.
// The test runs the `ask` function as server.js has it (its source text read from server.js), with stub fetches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const start = src.indexOf('const ask = async (nodes) => {', src.indexOf('const postingLessAbsent'));
const end = src.indexOf('const claim = await presence.absentForPosting', start);
const body = src.slice(start, end).replace(/^const ask = /, 'return ').replace(/;\s*$/, '');
const evil = 'https://seat-evil.example', honest = 'https://seat-honest.example', door = 'https://candidate.example';
const askWith = (answers, candidates) => {
  const fetch = async (u) => {
    const base = [evil, honest, door].find((b) => u.startsWith(b));
    return { ok: true, json: async () => answers[base] || { presents: [], certs: [] } };
  };
  return new Function('networkSeats', 'ends', 'fetch', 'w', body)(() => [evil, honest], new Map(candidates.map((c) => [c, door])), fetch, { toMs: 1 });
};

test('#5387 one seat\'s 4,096 repeated or junk /presence rows do not push the candidate\'s own PRESENT out', async () => {
  assert.ok(start > 0 && end > start, 'postingLessAbsent ask found in server.js');
  const candidate = 'ab'.repeat(32), realPresent = 'cd'.repeat(97);
  for (const junk of [Array(4096).fill('ee'.repeat(97)), Array.from({ length: 4096 }, (_, i) => i.toString(16).padStart(194, '0'))]) {
    const ask = askWith({ [evil]: { presents: junk, certs: [] }, [door]: { presents: [realPresent], certs: [] } }, [candidate]);
    const got = await ask([candidate]);
    assert.ok(got.presents.includes(realPresent), 'the candidate\'s PRESENT reaches the claim');
    assert.ok(got.presents.length <= 4096);
  }
});

test('#5387 one seat\'s 8,192 junk certificates do not push a real certificate out', async () => {
  const candidate = 'ab'.repeat(32), realCert = 'cc'.repeat(80);
  const junk = Array.from({ length: 8192 }, (_, i) => i.toString(16).padStart(160, '0'));
  const ask = askWith({ [evil]: { presents: [], certs: junk }, [honest]: { presents: [], certs: [realCert] } }, [candidate]);
  const got = await ask([candidate]);
  assert.ok(got.certs.includes(realCert), 'the honest seat\'s certificate reaches the claim');
  assert.ok(got.certs.length <= 8192);
});

test('#5387 honest seats answering the same rows: each row once, none lost', async () => {
  const nodes = Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(64, '0'));
  const rows = nodes.map((n) => n + 'ff'.repeat(65));
  const same = { presents: rows, certs: [] };
  const ask = askWith({ [evil]: same, [honest]: same, [door]: same }, nodes);
  const got = await ask(nodes);
  assert.equal(got.presents.length, 300, 'every distinct row kept once');
  assert.deepEqual(new Set(got.presents), new Set(rows));
});
