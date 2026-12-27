// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7013: the hosting seat says the first time a round's page is asked for, and each closing seat one line with the entries, those that sent something, and
// whether the page was asked here. The round and its times only. Bounded, and a fault in it never reaches a request or a close.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { playSeen, playOfRound, playersLoad, PLAY_COUNT_MOST, PLAY_KNOWN_MARGIN_MS, PLAY_STALE_MS } from '../src/play-seen.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z'), A = 'a1'.repeat(32), B = 'b2'.repeat(32), C = 'c3'.repeat(32);
function seen(more = {}) {
  const t = { now: NOW, lines: [], due: [] };
  t.plays = playSeen({ log: (l) => t.lines.push(l), now: () => t.now, later: (f, ms) => t.due.push({ f, ms }), ...more });
  t.run = () => t.due.splice(0).forEach((d) => d.f());
  return t;
}
const M = PLAY_KNOWN_MARGIN_MS;   // an entry this long after the process started could have had its page seen
const read = (over = {}) => () => ({ paid: true, entries: 2, sent: 1, firstJoinedMs: NOW + M + 1000, endMs: null, ...over });

test('#7013 the first request of a round says one line with the seconds to the start; the next says nothing', () => {
  const t = seen();
  t.plays.asked(A, NOW + 42_400); t.plays.asked(A, NOW + 42_400); t.plays.asked(B, NOW - 3000);
  assert.deepEqual(t.lines, [`[play] ${A.slice(0, 16)} page asked at 2026-12-23T12:00:00.000Z, 42 s to the start`,
    `[play] ${B.slice(0, 16)} page asked at 2026-12-23T12:00:00.000Z, -3 s to the start`]);
});

test('#7013 a closed round: one line two minutes after, saying paid, entries, sent and whether the page was asked - once, however often the close runs', () => {
  const t = seen();
  t.now = NOW + 5000;
  t.plays.asked(A, NOW + 60_000);
  t.plays.closed(A, read()); t.plays.closed(A, read()); t.plays.closed(B, read({ entries: 3, sent: 0 })); t.plays.closed(C, read({ paid: false, sent: null, entries: 600 }));
  assert.deepEqual(t.due.map((d) => d.ms), [120_000, 120_000, 120_000]);
  t.run();
  const at = '2026-12-23T12:00:05.000Z';
  assert.deepEqual(t.lines.slice(1), [`[play] ${A.slice(0, 16)} closed at ${at}: paid, 2 entries, 1 sent, page asked`,
    `[play] ${B.slice(0, 16)} closed at ${at}: paid, 3 entries, 0 sent, page not asked`, `[play] ${C.slice(0, 16)} closed at ${at}: free, 600 entries, ? sent, page not asked`]);
  t.plays.closed(A, read()); t.plays.asked(A, NOW);
  assert.equal(t.due.length + t.lines.length, 4, 'a round said closed is not said again, nor its page');
});

test('#7013 "not asked" needs the process to have run well before the first entry, and nothing forgotten since; an empty round says nothing', () => {
  const t = seen({ most: 2 });
  t.plays.closed(A, read({ firstJoinedMs: NOW + M - 1 })); t.plays.closed(B, () => null);
  t.run();
  assert.match(t.lines[0], /page unknown$/, 'a page opened before a restart may be joined after it'); assert.equal(t.lines.length, 1);
  t.now = NOW + 10_000;
  for (const rid of ['01', '02', '03']) t.plays.asked(rid.repeat(32), NOW);   // the first is forgotten
  t.plays.closed(C, read({ firstJoinedMs: NOW + M + 5000 })); t.plays.closed('d4'.repeat(32), read({ firstJoinedMs: NOW + M + 20_000 }));
  t.run();
  assert.match(t.lines.at(-2), /page unknown$/); assert.match(t.lines.at(-1), /page not asked$/);
});

test('#7013 the line carries the round\'s own end, and a round long past says nothing: a close run again after a restart is not news', () => {
  const t = seen();
  t.plays.closed(A, read({ endMs: NOW - 600_000 })); t.plays.closed(B, read({ endMs: NOW - PLAY_STALE_MS - 1 })); t.plays.closed(C, read({ endMs: NOW + 600_000 }));
  t.run();
  assert.deepEqual(t.lines.map((l) => / closed at (\S+):/.exec(l)[1]), [new Date(NOW - 600_000).toISOString(), new Date(NOW).toISOString()]);
});

test('#7013 a seat\'s own look at another seat is no player\'s load: only a browser\'s page or frame counts', () => {
  // what lookAtPlay sends: node's fetch, no Sec-Fetch-Dest
  assert.equal(playersLoad({ 'user-agent': 'node', 'sec-fetch-mode': 'cors', accept: '*/*' }), false);
  assert.equal(playersLoad({}), false);
  assert.equal(playersLoad({ 'sec-fetch-dest': 'empty', 'user-agent': 'Mozilla/5.0' }), false, 'a script\'s read ahead opens nothing');
  for (const dest of ['document', 'iframe']) assert.equal(playersLoad({ 'sec-fetch-dest': dest, 'user-agent': 'Mozilla/5.0' }), true, dest);
  assert.equal(playersLoad({ 'user-agent': 'Mozilla/5.0 (an old browser)' }), true);
});

test('#7013 a fault in the line or the read reaches no one', () => {
  const t = seen({ log: () => { throw new Error('pipe'); } });
  assert.doesNotThrow(() => { t.plays.asked(A, NOW); t.plays.closed(A, () => { throw new Error('db'); }); t.plays.closed(B, read()); t.run(); });
  const u = seen(); u.plays.closed(B, () => { throw new Error('database is locked'); });
  assert.doesNotThrow(() => u.run()); assert.match(u.lines[0], /closed: not read \(database is locked\)$/);
});

/** A store with one round and `n` entries. */
function stored(n) {
  const db = openStore(':memory:'), rid = Buffer.alloc(32, 7), ids = Array.from({ length: n }, (_, i) => Buffer.alloc(32, i + 1));
  db.exec('PRAGMA foreign_keys = OFF');   // (the rows here stand alone: no round, no decodable entry)
  ids.forEach((id, i) => db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(id, rid, Buffer.alloc(1), NOW + i));
  return { db, rid, ids };
}

test('#7013 the store says who sent something: a mark taken, offered, refused or too late, an input batch, a revealed move', () => {
  const { db, rid, ids } = stored(8), x = Buffer.alloc(1);
  db.prepare('INSERT INTO checkpoints (round_id, entry_id, tick, checkpoint_id, bytes, received_ms) VALUES (?, ?, 0, ?, ?, 1)').run(rid, ids[0], x, x);
  db.prepare('INSERT INTO batches (round_id, entry_id, seq, batch_id, bytes) VALUES (?, ?, 0, ?, ?)').run(rid, ids[1], x, x);
  db.prepare('INSERT INTO offered_marks (round_id, entry_id, tick, checkpoint_id, bytes, seen_ms) VALUES (?, ?, 0, ?, ?, 1)').run(rid, ids[2], x, x);
  db.prepare('INSERT INTO head_to_head_reveals (round_id, entry_id, move, salt, received_ms) VALUES (?, ?, 1, ?, 1)').run(rid, ids[3], x);
  db.prepare('INSERT INTO refused_first_marks (entry_id, round_id, mark, why, at_ms) VALUES (?, ?, ?, ?, 1)').run(ids[4], rid, x, 'late');
  db.prepare('INSERT INTO start_forfeits (entry_id, round_id, mark_tick, last_tick, mark, why, decided_ms) VALUES (?, ?, 0, 1, ?, ?, 1)').run(ids[5], rid, x, 'late');
  assert.deepEqual(playOfRound(db, rid, { paid: false, endMs: 5 }), { paid: false, entries: 8, sent: 6, firstJoinedMs: NOW, endMs: 5 });
  assert.equal(playOfRound(db, rid, { paid: false, pickOf: () => true }).sent, 8, 'a pick is what a market entry sends');
  assert.equal(playOfRound(db, rid, { paid: false, pickOf: () => { throw new Error('old'); } }).sent, 6);
  assert.equal(playOfRound(db, Buffer.alloc(32, 9), { paid: true }), null);
  assert.ok(PLAY_COUNT_MOST >= 64);
});

test('#7013 in a round with stake only the entries whose stake this seat saw are counted', () => {
  const { db, rid, ids } = stored(4), x = Buffer.alloc(1);
  assert.equal(playOfRound(db, rid, { paid: true }), null, 'entries with no stake seen are nobody\'s paid entry');
  db.prepare('INSERT INTO stake_seen (entry_id, paid_msat, seen_ms) VALUES (?, 1000, 1)').run(ids[1]);
  db.prepare('INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, 1)').run(ids[2], rid, 'o', 'f', 'c');
  db.prepare('INSERT INTO batches (round_id, entry_id, seq, batch_id, bytes) VALUES (?, ?, 0, ?, ?)').run(rid, ids[0], x, x);   // an entry without stake sent: not counted
  assert.deepEqual(playOfRound(db, rid, { paid: true }), { paid: true, entries: 2, sent: 0, firstJoinedMs: NOW + 1, endMs: null });
});

test('#7013 a served round: a seat\'s look at the page says nothing, a player\'s frame says it once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'play-seen-7013-')), client = Buffer.from('<!doctype html><title>hosted 7013</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'play-seen-7013', core, clients: [fromHex(createHash('sha256').update(client).digest('hex'))], revealWindowMs: 3600000n });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] }, slot = bondedChainSlot();
  const lines = [], said = console.log;
  console.log = (...a) => { if (String(a[0]).startsWith('[play] ')) lines.push(String(a[0])); else said(...a); };
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const other = new Uint8Array(32).fill(0x44), at = `http://127.0.0.1:${d.port}`;
    const drafted = { ...contractFor([d.round.pubkey, schnorr.getPublicKey(other)], 1000n, [at]), gameId: g.gameId, protocolVersion: 40,
      simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, `http://localhost:${d.port}`],
      hostedGames: [g.gameId], protocolVersions: Array.from({ length: 40 }, (_, i) => i + 1), signers: [d.round.identity.secret, other] }).censusRoot };
    d.round.open(c);
    const url = `${at}/play/${toHex(roundId(c))}`, get = async (headers) => { const r = await fetch(url, { headers }); assert.equal(r.status, 200, await r.clone().text()); await r.arrayBuffer(); };
    await get({});   // as a committee seat looks (lookAtPlay: node's own fetch)
    await get({ 'sec-fetch-dest': 'empty' });
    assert.deepEqual(lines, []);
    await get({ 'sec-fetch-dest': 'iframe' }); await get({ 'sec-fetch-dest': 'document' });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\[play\] [0-9a-f]{16} page asked at /);
  } finally { console.log = said; await d.close(); }
});

test('#7013 the seat says it where the page is served and where a round closes, after the answer has gone', () => {
  const s = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(s, /res\.end\(req\.method === 'HEAD' \? undefined : a\.body\);\n\s+if \(req\.method === 'GET' && playersLoad\(req\.headers\)\) plays\.asked\(m\[1\], Number\(contract\.startTimeMs\)\);/);
  assert.doesNotMatch(s.slice(s.indexOf('const playReport'), s.indexOf('function afterClose')), /entriesOf/, 'one entry is read, not all');
  assert.match(s, /function afterClose\(roundIdBytes\) \{\n\s+const key = toHex\(roundIdBytes\);\n\s+plays\.closed\(key, \(\) => playReport\(roundIdBytes\)\);/);
});
