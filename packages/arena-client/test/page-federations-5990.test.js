// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FEDERATION THAT IS DOWN HOLDS NO OTHER (kanban #5990, the critic's B2): the lobby's own federation silent, and a stake another federation of
// the player could pay was held or refused; the balance was not read until every wallet had opened. The page's own lines are run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (from, to) => { const a = HTML.indexOf(from), b = HTML.indexOf(to, a + from.length); assert.ok(a > 0 && b > a, `the page has ${from.trim().slice(0, 60)}`); return HTML.slice(a, b); };
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const OWN = 'a'.repeat(64), OTHER = 'b'.repeat(64);

/** The wallet helpers of the page on a clock the test moves, over rounds of both federations. */
function page() {
  const clock = { now: 1_000_000, timers: [] }, said = [];
  const window = { ARENA_H2H_LEAD_MS: () => 15000, ARENA_WALLETS: new Map(), ARENA_OPENING: new Map(), ARENA_OPEN_FAILED: new Set(),
    ARENA_LOBBY_ROWS: [{ id: 'own-round', entryCloseMs: clock.now + 600000, contract: { federationId: OWN } }, { id: 'other-round', entryCloseMs: clock.now + 600000, contract: { federationId: OTHER } }] };
  const el = () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {}, set textContent(v) { said.push(v); }, get textContent() { return ''; } });
  const fakes = { window, document: { getElementById: () => null, createElement: el, body: el() }, localStorage: { getItem: () => null, setItem() {} }, performance: { now: () => clock.now - 999000 },
    setTimeout: (f, ms) => clock.timers.push({ at: clock.now + ms, f }), Date: { now: () => clock.now }, console: { log() {}, warn() {} } };
  new Function(...Object.keys(fakes), between('    const WALLET_OPEN_GUESS_MS', '    window.ARENA_HOSTED_READY = '))(...Object.values(fakes));
  /** A wallet of `fed` open with `sats`, the balance read again. */
  const opens = (fed, sats) => {
    window.ARENA_WALLETS.set(fed, {}); window.ARENA_OPENING.delete(fed); if (window.ARENA_OWN_OPENING && window.ARENA_OWN_OPENING.fed === fed) window.ARENA_OWN_OPENING = null;
    const parts = [...((window.ARENA_WALLET_BALANCE && window.ARENA_WALLET_BALANCE.parts) || []).filter((p) => p.federation !== fed), { federation: fed, sats, arriving: 0, merging: 0 }];
    window.ARENA_WALLET_BALANCE = { sats: parts.reduce((n, p) => n + p.sats, 0), arriving: 0, merging: 0, moving: 0, pending: 0, parts }; window.ARENA_WALLET_READ_AT = clock.now;
  };
  const silent = (fed) => { window.ARENA_OWN_OPENING = { fed, at: clock.now }; };
  const pass = async (ms) => { const end = clock.now + ms; for (;;) { await flush(); const due = clock.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; clock.timers.splice(clock.timers.indexOf(due), 1); clock.now = Math.max(clock.now, due.at); due.f(); } clock.now = end; await flush(); };
  const wait = (rid, cost = 100) => { const got = { done: null }; window.ARENA_WALLET_WAIT(rid, cost).then((r) => { got.done = { ...r, at: clock.now - 1_000_000 }; }); return got; };
  return { window, opens, silent, pass, wait, said, clock };
}

test('own federation silent, money in the second: its round is paid at once; the own round waits, said to be slow, until its 90 s are over', async () => {
  const p = page(); p.silent(OWN); p.opens(OTHER, 3000);
  assert.equal(p.window.ARENA_WALLET_CANNOT_YET(100, 'other-round'), null, 'the silent one holds nothing back');
  const other = p.wait('other-round'); await p.pass(10); assert.deepEqual(other.done, { ok: true, at: 0 });
  const own = p.wait('own-round'); await p.pass(30000);
  assert.equal(own.done, null, 'slow is not down');
  assert.match(p.window.ARENA_WALLET_CANNOT_YET(100, 'own-round').words, /federation of this round is slow, still waiting\./);
  await p.pass(70000);
  assert.equal(own.done.ok, false); assert.match(own.done.why, /could not reach this round\u2019s federation in time\. Nothing was placed/); assert.ok(own.done.at >= 90000);
  assert.equal(p.said.filter((x) => /not answering/.test(x)).length, 0);
  assert.equal(p.window.ARENA_WALLET_CANNOT_YET(100, 'other-round'), null, 'and still nothing of it holds the other');
});

test('a federation is down only when its open failed twice, some seconds apart: once is asked again', async () => {
  const p = page(); p.window.ARENA_OPEN_DID_NOT(OWN);
  let asks = 0; p.window.ARENA_OPEN_WALLET_EARLY = () => { asks += 1; p.window.ARENA_OPEN_FAILED.delete(OWN); p.window.ARENA_OPEN_FAILS = new Map(); p.opens(OWN, 3000); };
  const own = p.wait('own-round'); await p.pass(2000);
  assert.equal(own.done.ok, true, 'asked again, it opened'); assert.equal(asks, 1);
  const q = page(); q.window.ARENA_OPEN_DID_NOT(OWN); q.window.ARENA_OPEN_DID_NOT(OWN);
  assert.ok(!(q.window.ARENA_WALLET_CANNOT_YET(100, 'own-round') || {}).down, 'twice at once is not yet down');
  const move = q.wait('own-round'); await q.pass(10000);
  assert.equal(move.done.ok, false); assert.match(move.done.why, /federation of this round is not answering\. Nothing was placed/); assert.ok(move.done.at >= 5000 && move.done.at <= 6000);
  q.opens(OTHER, 0); assert.equal(q.window.ARENA_WALLET_CANNOT_YET(100, 'other-round'), null, 'a round of the other one is the join\'s to answer');
});

test('an open of 20 s is waited for, and the move goes in', async () => {
  const p = page(); p.silent(OWN); const own = p.wait('own-round'); await p.pass(20000); assert.equal(own.done, null);
  p.opens(OWN, 3000); await p.pass(1000); assert.equal(own.done.ok, true);
});

test('own federation slow (10 s), the second open at once: the second pays now, the own round waits for its wallet and pays', async () => {
  const p = page(); p.silent(OWN); p.opens(OTHER, 3000);
  const other = p.wait('other-round'), own = p.wait('own-round'); await p.pass(10);
  assert.equal(other.done.ok, true); assert.equal(own.done, null);
  await p.pass(9000); assert.equal(own.done, null, 'still opening, not given up'); p.opens(OWN, 3000); await p.pass(1000);
  assert.equal(own.done.ok, true); assert.ok(own.done.at >= 9000 && own.done.at <= 11000);
});

test('what a federation that is down holds is not sats on their way', () => {
  const p = page(); p.opens(OTHER, 0); p.window.ARENA_OPEN_DID_NOT(OWN); p.window.ARENA_OPEN_DID_NOT(OWN); p.clock.now += 6000;
  p.window.ARENA_WALLET_BALANCE.parts.push({ federation: OWN, sats: 500, arriving: 0, merging: 500 }); p.window.ARENA_WALLET_BALANCE.sats = 500; p.window.ARENA_WALLET_BALANCE.merging = 500;
  const not = p.window.ARENA_WALLET_CANNOT_YET(100, 'other-round');
  assert.equal(not.down, true); assert.match(not.words, /in a federation that is not answering/);
});

test('the balance is read without waiting for a federation that does not open; one that opens later is summed then', async () => {
  const body = between('          if (seed && missing.length && ARENACLIENT.openPlayerWallet) {', '          let sum = 0n');
  const opens = {}, kept = [], sums = [], timers = [];
  const window = { ARENA_WALLETS: new Map(), ARENA_KEEP_WALLET: (f) => kept.push(f), ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_SUM_BALANCES: () => { sums.push(kept.slice()); } };
  const ARENACLIENT = { fromHex: (h) => h, rememberedInvite: (v, f) => 'fed1' + f.slice(0, 4), openPlayerWallet: ({ federationId }) => new Promise((ok, no) => { opens[federationId] = { ok, no }; }) };
  const run = new Function('window', 'ARENACLIENT', 'vault', 'seed', 'missing', 'statuses', 'summing', 'setTimeout', 'console', `return (async () => {\n${body}\n})();`);
  let read = false;
  run(window, ARENACLIENT, () => ({}), 'seed', [OWN, OTHER], [], Promise.resolve(), (f, ms) => timers.push({ f, ms }), { log() {} }).then(() => { read = true; });
  await flush(); opens[OTHER].ok({}); await flush();
  assert.equal(read, false, 'a little time for the slower one');
  assert.deepEqual(timers.map((t) => t.ms), [2500]); timers[0].f(); await flush();
  assert.equal(read, true, 'read with what is open'); assert.deepEqual(kept, [OTHER]); assert.deepEqual([...window.ARENA_OPENING.keys()], [OWN]);
  opens[OWN].ok({}); await flush(); assert.deepEqual(sums, [[OTHER, OWN]], 'summed again when it came');
});

test('a wallet that opens late is summed when it opens, not when the silent one has given up', async () => {
  const body = between('          if (seed && missing.length && ARENACLIENT.openPlayerWallet) {', '          let sum = 0n'), THIRD = 'c'.repeat(64);
  const opens = {}, kept = [], sums = [], timers = [];
  const window = { ARENA_WALLETS: new Map(), ARENA_KEEP_WALLET: (f) => kept.push(f), ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_SUM_BALANCES: () => { sums.push(kept.slice()); } };
  const ARENACLIENT = { fromHex: (h) => h, rememberedInvite: () => 'fed1', openPlayerWallet: ({ federationId }) => new Promise((ok, no) => { opens[federationId] = { ok, no }; }) };
  const run = () => new Function('window', 'ARENACLIENT', 'vault', 'seed', 'missing', 'statuses', 'summing', 'setTimeout', 'console', `return (async () => {\n${body}\n})();`)(window, ARENACLIENT, () => ({}), 'seed', [OWN, OTHER, THIRD].filter((f) => !kept.includes(f)), [], Promise.resolve(), (f, ms) => timers.push({ f, ms }), { log() {} });
  run(); await flush(); timers[0].f(); await flush();
  opens[OTHER].ok({}); await flush(); assert.deepEqual(sums, [[OTHER]], 'the second one is in the sum while the others still open');
  let read = false; run().then(() => { read = true; }); await flush(); assert.equal(read, true, 'a later sum waits for none that is already slow');
  opens[THIRD].ok({}); await flush(); assert.deepEqual(sums.at(-1), [OTHER, THIRD]);
});

test('the player is told beside the number, and a sum that lacks a federation is not kept as his balance', () => {
  const now = 1_000_000;
  const window = { ARENA_HELD_FEDS: [OWN, OTHER], ARENA_WALLETS: new Map([[OTHER, {}]]), ARENA_OPENING: new Map(), ARENA_OPEN_FAILED: new Set([OWN]) };
  new Function('window', 'Date', between('    window.ARENA_FEDS_LACKING = () => {', '    function paintHeaderBalance() {'))(window, { now: () => now });
  assert.equal(window.ARENA_FEDS_LACKING(), '1 federation is not answering');
  window.ARENA_OPEN_FAILED.clear(); window.ARENA_OPENING.set(OWN, { at: now - 5000 }); assert.equal(window.ARENA_FEDS_LACKING(), '', 'still within its time');
  window.ARENA_OPENING.set(OWN, { at: now - 20000 }); assert.equal(window.ARENA_FEDS_LACKING(), '1 federation is slow');
  const keep = between('            window.ARENA_HELD_FEDS = held;', '            // kanban #5990: a balance read from a wallet');
  for (const [opening, failed, want] of [[[OWN], [], 0], [[], [OWN], 0], [[], [], 1]]) {
    const kept = [], w = { ARENA_WALLETS: new Map([[OTHER, {}]]), ARENA_OPENING: new Map(opening.map((f) => [f, { at: now }])), ARENA_OPEN_FAILED: new Set(failed), ARENA_WALLET_BALANCE: {} };
    new Function('window', 'held', 'lastBalance', keep)(w, [OWN, OTHER], (b) => kept.push(b));
    assert.equal(kept.length, want);
  }
  assert.match(HTML, /bal && window\.ARENA_FEDS_LACKING \? window\.ARENA_FEDS_LACKING\(\) : ''/, 'beside the number in the wallet bar');
  assert.match(HTML, /hb && window\.ARENA_FEDS_LACKING && window\.ARENA_FEDS_LACKING\(\) \? /, 'and in a game\'s header');
});

test('a federation called down is asked once more behind the answer, so the next move goes in when it is back', async () => {
  const p = page(); p.window.ARENA_OPEN_DID_NOT(OWN); p.window.ARENA_OPEN_DID_NOT(OWN); p.clock.now += 6000;
  const asked = []; let back = false;
  p.window.ARENA_OPEN_WALLET_EARLY = () => { asked.push('open'); if (back) { p.window.ARENA_OPEN_FAILED.delete(OWN); p.window.ARENA_OPEN_FAILS.delete(OWN); p.opens(OWN, 3000); } };
  p.window.ARENA_SUM_BALANCES = () => { asked.push('sum'); };
  const first = p.wait('own-round'); await p.pass(100);
  assert.equal(first.done.ok, false); assert.deepEqual(asked, ['open', 'sum'], 'asked for again, though the move is refused');
  // an order is refused from the same look, and that asks too - at most every 3 s
  back = true; p.clock.now += 1000; assert.equal(p.window.ARENA_WALLET_CANNOT_YET(100, 'own-round').down, true); assert.equal(asked.length, 2);
  p.clock.now += 3000; assert.equal(p.window.ARENA_WALLET_CANNOT_YET(100, 'own-round').down, true, 'this answer is still the old one');
  assert.equal(p.window.ARENA_WALLET_CANNOT_YET(100, 'own-round'), null, 'the next one finds it back');
  const next = p.wait('own-round'); await p.pass(100); assert.equal(next.done.ok, true);
});
