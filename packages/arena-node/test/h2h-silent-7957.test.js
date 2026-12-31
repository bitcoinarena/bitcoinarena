// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7957: the auditor of head-to-head rounds looks at rounds side by side. With three of seven seats silent one round takes 12 s, so one after
// the other only four of those closing together were audited before their cutoff. The auditor is driven as server.js drives it (a pass every 3 s).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const seats = Array.from({ length: 7 }, (_, i) => { const secret = taggedHash('test/7957', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = seats.map((s) => s.pubkey), contract = { gameVerifySlots: 7, entryCloseMs: 1000n };
const urls = seats.map((_, i) => `http://seat${i}`), b32 = new Uint8Array(32).fill(7);
const self = taggedHash('test/7957-self', b32);
const decideOf = ([x, y]) => (x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN });

function roundOf(k) {
  const roundId = new Uint8Array(32).fill(k + 100);
  const es = [[1, 1, DELIVERED, 2], [2, 0, FAILED, 0]].map(([n, move, outcome, score]) => {
    const player = new Uint8Array(32).fill(n), id = toHex(player), salt = new Uint8Array(32).fill(n + 10);
    const transcriptHash = transcriptBytesHash(Uint8Array.of(...player, move, ...salt));
    const results = seats.slice(0, 5).map((s) => { const r = { roundId, playerPubkey: player, outcome, score, transcriptHash, simCoreHash: b32, nodePubkey: s.pubkey }; return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
    return { row: { id, entry: id, results }, reveal: { entry: id, move, salt: toHex(salt), receivedMs: 1500 }, commit: headToHeadCommit({ roundId, entryKey: player, move, salt }), player };
  });
  return { roundId, id: toHex(roundId), es };
}

/** A gate: what waits for `wait()` goes on once `open()` is called. */
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { open, wait: () => p }; };
/** Waits for `cond`, at most `ms`. */
async function until(cond, ms = 4000) { const end = Date.now() + ms; while (!cond()) { assert.ok(Date.now() < end, `never came: ${cond}`); await new Promise((r) => setTimeout(r, 5)); } }
const settle = () => new Promise((r) => setTimeout(r, 100));

/** An auditor over seats that answer from memory: `silent` of them never answer; a round in `empty` has no entry; `onRead(id)`, `onPost(id)` and
 *  `onDecide()` may hold an answer back; `padded(id, seat, running)` the bytes of blanks before that seat's /audit-run, sent in pieces;
 *  `slow(id, seat, sent)` is waited for before each piece. */
function bench({ rounds, silent = 0, empty = new Set(), closeMs = () => Date.now() + 60_000, onRead, onPost, onDecide, padded, slow, ...over } = {}) {
  const byId = new Map(rounds.map((r) => [r.id, r]));
  const seen = { reads: [], posts: new Map(), decides: 0, asking: 0, most: 0, log: [], large: new Set(), mostLarge: 0 };
  const fetcher = (url, init) => new Promise((resolve, reject) => {
    const u = new URL(url), seat = Number(u.hostname.slice(4));
    if (seat >= 7 - silent) { if (init.signal.aborted) return reject(init.signal.reason); init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }); }
    const post = u.pathname === '/h2h-audit', id = post ? toHex(init.body.subarray(3, 35)) : u.searchParams.get('round');
    if (u.pathname === '/audit-run' && seat === 0) seen.reads.push(id);
    if (post) seen.posts.set(id, (seen.posts.get(id) || 0) + 1);
    if (seat >= 7 - silent) return;
    const r = byId.get(id), es = empty.has(id) ? [] : r.es;
    const list = () => {
      const text = JSON.stringify(u.pathname === '/audit-run' ? { entries: es.map((e) => e.row) } : { reveals: es.map((e) => e.reveal) });
      const pad = u.pathname === '/audit-run' && padded?.(id, seat);
      return pad ? new Response(paddedBody(pad, text, id, init.signal, seat)) : new Response(text);
    };
    Promise.resolve(post ? onPost?.(id) : onRead?.(id)).then(() => resolve(post ? new Response('', { status: 201 }) : list()), reject);
  });
  // the rounds that had a body past 8 MB sent to them, and the most of them looked at at once
  function paddedBody(pad, text, id, signal, seat) {
    const piece = new Uint8Array(65536).fill(32);
    let sent = 0;
    return new ReadableStream({ async pull(c) {
      await slow?.(id, seat, sent); if (signal.aborted) return c.error(signal.reason);
      if (sent >= pad) { c.enqueue(new TextEncoder().encode(text)); return c.close(); }
      c.enqueue(piece); sent += piece.length;
      if (sent > 9 * 1024 * 1024) { seen.large.add(id); seen.mostLarge = Math.max(seen.mostLarge, [...seen.large].filter((x) => auditor.running.has(x)).length); }
    } }, { highWaterMark: 0 });
  }
  const net = h2hAuditorNet({ seatsFor: () => urls, committeeFor: () => committee, contractOf: () => contract, fetcher, entryIdOf: (_e, b) => b, revealWindowOf: () => 10_000n,
    decodeEntry: (b) => ({ sessionPubkey: b, entry: b, commit: null }),
    decideFor: () => ({ config: null, moveCount: 3, players: 2, decide: async (m) => {
      seen.decides++; seen.most = Math.max(seen.most, ++seen.asking);
      await (onDecide ? onDecide() : new Promise((go) => setTimeout(go, 50)));
      seen.asking--; return decideOf(m);
    } }) });
  const dataFor = async (rid, ...a) => { const d = await net.dataFor(rid, ...a); if (d) for (const e of d.check.entries) e.commit = byId.get(toHex(rid)).es.find((x) => toHex(x.player) === toHex(e.entryId)).commit; return d; };
  const closes = new Map(rounds.map((r, k) => [r.id, closeMs(k)]));
  const state = { due: rounds };
  const auditor = new H2hAuditor({ selfKey: self, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64),
    due: () => state.due.map((r) => ({ roundId: r.roundId, closeMs: closes.get(r.id), leadMs: 10_000 })),
    eligibleFor: () => ({ eligible: new Map([[toHex(self), 1n]]), total: 1n }), dataFor, post: net.post, log: (m) => seen.log.push(m), ...over });
  return { auditor, seen, state };
}
/** A pass every 3 s, none waiting for the one before (server.js), until `ended` or for `ms`. */
async function drive(auditor, ended, ms = 60_000) {
  const passes = [], end = Date.now() + ms;
  for (let at = 0; !ended() && Date.now() < end;) {
    if (Date.now() >= at) { passes.push(auditor.pass()); at = Date.now() + 3000; }
    await new Promise((r) => setTimeout(r, 20));
  }
  await Promise.all(passes);
}
const rounds = (n, from = 0) => Array.from({ length: n }, (_, k) => roundOf(from + k));
const saidOf = (auditor) => { const said = {}; for (const v of auditor.done.values()) said[v] = (said[v] || 0) + 1; return said; };

test('12 rounds closing together are all audited', async () => {
  const closeAt = Date.now() + 60_000, all = rounds(12);
  const { auditor, seen } = bench({ rounds: all, silent: 3, closeMs: () => closeAt });
  await drive(auditor, () => auditor.done.size >= 12);
  assert.deepEqual(saidOf(auditor), { audited: 12 });
  assert.ok(seen.most <= 2, `decides at once: ${seen.most}`);
});

test('at most 2 decides at once', async () => {
  const held = [];
  const { auditor, seen } = bench({ rounds: rounds(6), onDecide: () => new Promise((go) => held.push(go)) });
  const pass = auditor.pass();
  await until(() => held.length === 2); await settle();
  assert.equal(held.length, 2);
  for (let i = 0; i < 6; i++) { await until(() => held.length > i); held[i](); }
  assert.equal((await pass).length, 6);
  assert.equal(seen.most, 2);
});

test('with 9 and more rounds the soonest close is read first', async () => {
  const all = rounds(10), reading = gate(), from = Date.now() + 60_000;
  // due() hands them latest first
  const { auditor, seen } = bench({ rounds: all, closeMs: (k) => from + (10 - k) * 1000, onRead: reading.wait });
  const pass = auditor.pass();
  await until(() => seen.reads.length >= 8); await settle();
  assert.deepEqual(seen.reads, all.slice().reverse().slice(0, 8).map((r) => r.id));
  reading.open();
  assert.equal((await pass).length, 10);
});

test('a place is free once its round is signed, before the post is answered', async () => {
  const posting = gate();
  const { auditor, seen } = bench({ rounds: rounds(9), onPost: posting.wait });
  const pass = auditor.pass();
  await until(() => seen.posts.size === 9);
  assert.equal(auditor.done.size, 0);
  posting.open();
  assert.equal((await pass).length, 9);
});

test('a round not read yet goes before one that is read again', async () => {
  const empty = roundOf(0), fresh = roundOf(1), busy = rounds(8, 2), opens = new Map(busy.map((r) => [r.id, gate()]));
  const from = Date.now() + 60_000;
  const { auditor, seen, state } = bench({ rounds: [empty, fresh, ...busy], empty: new Set([empty.id]), closeMs: (k) => from + k * 1000,
    onRead: (id) => opens.get(id)?.wait() });
  state.due = [empty];
  await auditor.pass();
  assert.deepEqual(seen.reads, [empty.id]);
  assert.equal(auditor.done.size, 0);
  state.due = busy;
  const first = auditor.pass();
  await until(() => seen.reads.length === 9);
  state.due = [empty, fresh];
  const second = auditor.pass();
  await settle();
  assert.equal(seen.reads.length, 9);
  opens.get(busy[2].id).open();   // one of the places that go by how often read, not one of the two for the soonest close
  await until(() => seen.reads.length === 11);
  assert.deepEqual(seen.reads.slice(9), [fresh.id, empty.id]);
  for (const g of opens.values()) g.open();
  await Promise.all([first, second]);
});

test('8 empty rounds before a played one do not make it late', async () => {
  const all = rounds(9), played = all[8], from = Date.now() + 60_000;
  const { auditor, seen } = bench({ rounds: all, silent: 3, empty: new Set(all.slice(0, 8).map((r) => r.id)), closeMs: (k) => from + k * 100 });
  await drive(auditor, () => auditor.done.has(played.id));
  assert.equal(auditor.done.get(played.id), 'audited');
  assert.equal(auditor.done.size, 1);
  for (const r of all) assert.ok(seen.reads.includes(r.id));
});

test('one round that throws ends alone', async () => {
  const all = rounds(4), from = Date.now() + 60_000;
  let signs = 0;
  const { auditor, seen } = bench({ rounds: all, closeMs: (k) => from + k * 1000,
    eligibleFor: (rid) => { if (toHex(rid) === all[0].id) throw new Error('no set for this round'); return { eligible: new Map([[toHex(self), 1n]]), total: 1n }; },
    sign: () => { if (!signs++) throw new Error('signing failed'); return new Uint8Array(64); } });
  assert.equal((await auditor.pass()).length, 2);
  assert.deepEqual(saidOf(auditor), { audited: 2 });
  assert.ok(seen.log.some((m) => m.includes('no set for this round')));
  assert.ok(seen.log.some((m) => m.includes('signing failed')));
  assert.equal((await auditor.pass()).length, 1);   // the one whose signing failed is taken up again
  assert.deepEqual(saidOf(auditor), { audited: 3 });
});

test('two passes at once audit no round twice', async () => {
  const all = rounds(10), { auditor, seen } = bench({ rounds: all });
  const [a, b] = await Promise.all([auditor.pass(), auditor.pass()]);
  assert.equal(a.length + b.length, 10);
  assert.equal(seen.reads.length, 10);
  for (const r of all) assert.equal(seen.posts.get(r.id), 7);
});

test('a round whose cutoff passes while it waits for a place to read is late and not read', async () => {
  const reading = gate(), t0 = Date.now();
  let skew = 0;
  const { auditor, seen } = bench({ rounds: rounds(9), closeMs: () => t0 + 60_000, now: () => Date.now() + skew, onRead: reading.wait });
  const pass = auditor.pass();
  await until(() => seen.reads.length === 8);
  skew = 60_000; reading.open();
  assert.deepEqual(await pass, []);
  assert.deepEqual(saidOf(auditor), { late: 9 });
  assert.equal(seen.reads.length, 8);
});

test('a round whose cutoff passes while it waits for a place to decide is late and decide is not asked', async () => {
  const held = [], t0 = Date.now();
  let skew = 0;
  const { auditor, seen } = bench({ rounds: rounds(3), closeMs: () => t0 + 60_000, now: () => Date.now() + skew, onDecide: () => new Promise((go) => held.push(go)) });
  const pass = auditor.pass();
  await until(() => held.length === 2); await settle();
  skew = 60_000; held.forEach((go) => go());
  assert.deepEqual(await pass, []);
  assert.deepEqual(saidOf(auditor), { late: 3 });
  assert.equal(seen.decides, 2);
});

// Six rounds, one of seven seats silent, 4 s of reading left: less than the 6 s a silent seat is waited for, so every read ends at the reading end
// and they ask to decide together, the margin for signing and posting still free.
test('rounds whose reads all end at the reading end are all decided and audited', async () => {
  const closeAt = Date.now() + 10_000 + 2_000 + 4_000;
  const { auditor } = bench({ rounds: rounds(6), silent: 1, closeMs: () => closeAt, onDecide: () => new Promise((go) => setTimeout(go, 20)) });
  await drive(auditor, () => auditor.done.size >= 6);
  assert.deepEqual(saidOf(auditor), { audited: 6 });
});

const MB = 1024 * 1024;
test('of rounds a seat sends 40 MB each, one at a time holds such a body, and the small rounds beside them are audited', async () => {
  const all = rounds(8), hostile = new Set(all.slice(0, 4).map((r) => r.id));
  const { auditor, seen } = bench({ rounds: all, padded: (id, seat) => (seat === 0 && hostile.has(id) ? 40 * MB : 0) });
  await drive(auditor, () => auditor.done.size >= 8);
  assert.deepEqual(saidOf(auditor), { audited: 8 });
  assert.ok(seen.large.size >= 1);
  assert.equal(seen.mostLarge, 1);
});

test('rounds whose every seat sends a large answer are audited one after the other', async () => {
  const { auditor, seen } = bench({ rounds: rounds(3), padded: () => 10 * MB });
  await drive(auditor, () => auditor.done.size >= 3);
  assert.deepEqual(saidOf(auditor), { audited: 3 });
  assert.equal(seen.large.size, 3);
  assert.equal(seen.mostLarge, 1);
});

test('a round waiting for the place for a large answer gives up at its cutoff, and a run that failed gives the place back', async () => {
  const all = rounds(3), held = [], from = Date.now();
  const { auditor, seen, state } = bench({ rounds: all, padded: () => 10 * MB, onDecide: () => new Promise((go, fail) => held.push({ go, fail })),
    closeMs: (k) => from + 10_000 + 2_000 + (k === 1 ? 3_000 : 30_000) });
  state.due = [all[0]];
  const first = auditor.pass();
  await until(() => held.length === 1, 10_000);   // it holds the place while its game's decide is asked
  state.due = [all[1]];
  assert.deepEqual(await auditor.pass(), []);
  assert.equal(auditor.largeLine.waiting.size, 0);
  assert.equal(seen.large.has(all[1].id), false);
  held[0].fail(new Error('no verdict'));
  await first;
  assert.equal(auditor.large, null);
  state.due = [all[2]];
  const third = auditor.pass();
  await until(() => held.length === 2, 10_000);
  held[1].go();
  assert.equal((await third).length, 1);
});

// side by side: each waits up to a minute and a half of real time
describe('over most of a window', { concurrency: true }, () => {
test('a round first read before its results were agreed is read again although new rounds keep coming', async () => {
  const all = rounds(90), honest = all[0], empty = new Set(all.map((r) => r.id));
  const t0 = Date.now(), { auditor, seen, state } = bench({ rounds: all, silent: 1, empty, closeMs: (k) => t0 + (k ? 90_000 : 60_000) });
  state.due = [honest];
  const first = auditor.pass();
  await until(() => seen.reads.length === 1);
  state.due = all;   // 89 rounds nobody entered fall due after it, closing 30 s later
  setTimeout(() => empty.delete(honest.id), 2000);   // agreed 2 s later
  await drive(auditor, () => auditor.done.has(honest.id), 62_000);
  assert.equal(auditor.done.get(honest.id), 'audited');
  await first;
});

test('six rounds of large answers closing together are all audited with one of seven seats silent: the place is not held over the post', async () => {
  const closeAt = Date.now() + 60_000, { auditor } = bench({ rounds: rounds(6), silent: 1, padded: () => 10 * MB, closeMs: () => closeAt });
  await drive(auditor, () => auditor.done.size >= 6, 70_000);
  assert.deepEqual(saidOf(auditor), { audited: 6 });
});

test('three seats that drip past the large size in one round do not make another large round late', async () => {
  const all = rounds(3), closeAt = Date.now() + 60_000;
  const { auditor } = bench({ rounds: all, closeMs: (k) => closeAt + (k ? 0 : -1),
    padded: (id, seat) => (id === all[0].id ? (seat < 3 ? 80 * MB : 0) : id === all[1].id ? 10 * MB : 0),
    slow: (id, _seat, sent) => (id !== all[0].id || sent < 8 * MB + 65536 ? undefined : new Promise((go) => setTimeout(go, 55))) });
  await drive(auditor, () => auditor.done.size >= 3, 70_000);
  assert.equal(auditor.done.get(all[1].id), 'audited'); assert.equal(auditor.done.get(all[2].id), 'audited');
});

test('two rounds whose large answers take longer than one turn are both audited: a turn grows', async () => {
  const all = rounds(2), closeAt = Date.now() + 90_000;   // two turns cut off and two whole reads take 47 s, a window of 60 s leaves 48 s to read
  const { auditor } = bench({ rounds: all, padded: () => 10 * MB, closeMs: () => closeAt,
    slow: (_id, _seat, sent) => (sent < 8 * MB + 65536 ? undefined : new Promise((go) => setTimeout(go, 400))) });   // about 12 s past the large size
  await drive(auditor, () => auditor.done.size >= 2, 100_000);
  assert.deepEqual(saidOf(auditor), { audited: 2 });
});
});
