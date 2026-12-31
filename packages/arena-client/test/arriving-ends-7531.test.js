// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7531: arriving money is counted exactly, and a transaction the wallet never finishes is ended and lands by itself - but only when
// EVERY transaction still pending in that federation has been seen for over 10 minutes: recoverStuck names all of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { phraseRowName, forgetPhrase } from '../src/page-lock.js';
const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = HTML.indexOf(from), b = HTML.indexOf(to, a); assert.ok(a > 0 && b > a, from); return HTML.slice(a, b); };
const SUM = cut('      window.ARENA_WALLETS = window.ARENA_WALLETS || new Map();', '      // WHERE THE MONEY SITS, ON A TAP');
const F = 'aa'.repeat(32), G = 'cc'.repeat(32), T = 'bb'.repeat(32), T2 = 'dd'.repeat(32), f16 = (f) => f.slice(0, 16);
const MIN = 60000;
const store = () => Object.defineProperties({}, { getItem: { value(k) { return this[k] ?? null; } }, setItem: { value(k, v) { this[k] = String(v); } }, removeItem: { value(k) { delete this[k]; } } });
const row = (txid, accepted = true, msat = 31072) => ({ txid, msat, accepted });
const count = () => Math.floor(Date.now() / MIN);
// a federation's wallet: an output is pending until recoverStuck names it; it names every one of them
function wallet({ held = 868928n, rows = [row(T)], back = 0n, during = null } = {}) {
  // `count`: the federation's block count, moving with its consensus (here one a minute) unless the test sets it
  const w = { held, rows, recover: 0, detail: 0, warmBlockCount: async () => String(count()),
    balanceMsat: async () => String(w.held), issuingMsat: async () => String(w.rows.reduce((n, x) => n + BigInt(x.msat), 0n)),
    // `during`: what happens in the wallet while the page is between two of its reads (a stake sent)
    issuingDetail: async () => { w.detail++; const said = JSON.stringify(w.rows); if (during) { during(w); during = null; } return said; },
    recoverStuck: async () => { w.recover++; let got = 0n; for (const x of w.rows) { if (x.accepted) w.held += BigInt(x.msat); else { w.held += back; got += back; } } const ended = w.rows.length; w.rows = []; return JSON.stringify({ ended, reissuingMsat: Number(got) }); } };
  return w;
}
// the record as an earlier look left it: arriving since `minutes`, each transaction first seen that long ago unless `seen` says other
function noted(L, fed, { minutes, rows, seen }) {
  const all = JSON.parse(L.getItem('arena.arriving') || '{}'), at = Date.now() - minutes * MIN;
  const times = seen ?? Object.fromEntries(rows.filter((x) => x.txid).map((x) => [x.txid, at]));
  // the count of that look, at least two blocks ago
  all[key(fed)] = { why: 'change', sinceMs: at, etaMs: 0, sats: 31, held: 0, seen: times, counted: Object.fromEntries(Object.keys(times).map((id) => [id, count() - 2])) };
  L.setItem('arena.arriving', JSON.stringify(all));
}
const A = new Uint8Array(32).fill(1), B = new Uint8Array(32).fill(2);
const key = (fed = F, phrase = A) => phraseRowName(phrase, f16(fed));
const seenIn = (L, fed = F) => (JSON.parse(L.getItem('arena.arriving') || '{}')[key(fed)] || {}).seen || {};
function page(wallets, L = store(), phrase = A) {
  const window = { ARENA_FED_LOADS: new Map(), ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_PENDING_SATS: 0, ARENA_MONEY_ALERT: { credited() {}, creditedHas: () => false } };
  const C = { ledgerFederations: () => [], fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), openPlayerWallet: async () => null, issuingMsat: async (c) => BigInt(await c.issuingMsat()), recordReceived(v, fed, r) { (window.ROWS ||= []).push(r); }, phraseRowName };
  globalThis.hhmm ??= () => '00:00'; globalThis.ago ??= () => 'then';
  new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'setTimeout', 'const BroadcastChannel = undefined; const lastBalance = () => {};\n' + SUM)(window, C, () => phrase, () => L, (f, ms) => (ms === 15000 && L.unanswered ? setTimeout(f, 1) : ms > 2500 ? 0 : setTimeout(f, 0)));
  for (const [fed, w] of wallets) window.ARENA_KEEP_WALLET(fed, w);
  return { window, L };
}
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 2)); };
const sum = async (p) => { await p.window.ARENA_SUM_BALANCES(); await settle(); };
const tap = async (p) => { await p.window.ARENA_SUM_BALANCES(); await p.window.ARENA_ARRIVING_CHECK(); await settle(); };
const clock = (t) => { const real = Date.now; let skew = 0; Date.now = () => real() + skew; t.after(() => { Date.now = real; }); return (ms) => { skew += ms; }; };
function one({ minutes, rows, seen, ...rest }) {
  const w = wallet({ rows, ...rest }), L = store();
  if (minutes) noted(L, F, { minutes, rows: w.rows, seen });
  return { ...page([[F, w]], L), w };
}

for (const [held, whole] of [[1048928n, 1080], [868928n, 900]]) test(`#7531 whole balance: ${held} msat held and 31,072 arriving read ${whole} sat`, async () => {
  const p = one({ held }); await p.window.ARENA_SUM_BALANCES();
  const b = p.window.ARENA_WALLET_BALANCE, x = b.parts[0];
  assert.deepEqual([b.sats, x.sats, x.sats - x.arriving, b.sats - b.arriving], [whole, whole, Number(held / 1000n), Number(held / 1000n)], 'whole, and spendable is what is held');
});
test('#7531 control: an unknown transaction, 11 min, is recovered at the tap', async () => {
  const p = one({ minutes: 11, rows: [row(T, false)], back: 31072n }); await tap(p);
  assert.equal(p.w.recover, 1);
});
test('#7531 an ACCEPTED transaction still pending after 11 min is ended at the tap, nothing called lost', async () => {
  const p = one({ minutes: 11 }); await tap(p);
  assert.ok(p.w.detail > 0, 'the check asked the wallet'); assert.equal(p.w.recover, 1);
  await p.window.ARENA_SUM_BALANCES(); const b = p.window.ARENA_WALLET_BALANCE; assert.deepEqual([b.sats, b.arriving], [900, 0]); assert.doesNotMatch(b.arrivingLine, /lost/);
});
test('#7531 the same without any tap', async () => {
  const p = one({ minutes: 11 }); await sum(p); assert.equal(p.w.recover, 1);
});
test('#7531 at 1 min nothing is ended', async () => {
  const p = one({ minutes: 1, rows: [row(T, false)] }); await tap(p); assert.equal(p.w.recover, 0);
});

for (const accepted of [false, true]) test(`#7531 old money beside a stake 5 s old (${accepted ? 'accepted' : 'not yet known'}): nothing is ended, also at a tap`, async () => {
  const at = Date.now();
  const p = one({ minutes: 11, rows: [row(T), row(T2, accepted)], seen: { [T]: at - 11 * MIN, [T2]: at - 5000 } });
  await sum(p); await tap(p);
  assert.ok(p.w.detail > 0); assert.equal(p.w.recover, 0);
});
test('#7531 old unknown money beside a stake the page has not seen yet: nothing is ended', async () => {
  const p = one({ minutes: 11, rows: [row(T, false), row(T2, false)], seen: { [T]: Date.now() - 11 * MIN } });
  await sum(p); await tap(p); assert.equal(p.w.recover, 0);
});
test('#7531 both over 10 min: called once', async () => {
  const p = one({ minutes: 11, rows: [row(T), row(T2, false)], back: 31072n }); await sum(p); await tap(p); await tap(p);
  assert.equal(p.w.recover, 1);
});
test('#7531 a pending output without a transaction counts as young', async () => {
  const p = one({ minutes: 11, rows: [row(T, false), { msat: 5000 }] }); await sum(p); await tap(p); assert.equal(p.w.recover, 0);
});
test('#7531 a stake sent while the page looks is seen before anything is ended', async () => {
  const p = one({ minutes: 11, rows: [row(T, false)], during: (w) => { w.rows = [...w.rows, row(T2, false)]; } });
  await tap(p); assert.equal(p.w.recover, 0);
});
test('#7531 two federations: only the one that is old', async () => {
  const a = wallet({ rows: [row(T)] }), b = wallet({ rows: [row(T2)] }), L = store();
  noted(L, F, { minutes: 11, rows: a.rows }); noted(L, G, { minutes: 1, rows: b.rows });
  const p = page([[F, a], [G, b]], L); await tap(p); await tap(p);
  assert.deepEqual([a.recover, b.recover], [1, 0]);
});
test('#7531 two re-reads at once: one call', async () => {
  const p = one({ minutes: 11 }); await p.window.ARENA_SUM_BALANCES();
  await Promise.all([p.window.ARENA_SUM_BALANCES(), p.window.ARENA_SUM_BALANCES(), p.window.ARENA_ARRIVING_CHECK(), p.window.ARENA_ARRIVING_CHECK()]); await settle();
  assert.equal(p.w.recover, 1);
});
test('#7531 a reload keeps the first-seen times', async (t) => {
  const later = clock(t), L = store(), w = wallet();
  noted(L, F, { minutes: 11, rows: w.rows, seen: {} });
  await tap(page([[F, w]], L)); assert.equal(w.recover, 0, 'first seen now: young'); const first = seenIn(L)[T]; assert.ok(first > 0);
  later(9 * MIN); await tap(page([[F, w]], L)); assert.equal(w.recover, 0); assert.equal(seenIn(L)[T], first, 'kept, not stamped again');
  later(MIN + 1000); await tap(page([[F, w]], L)); assert.equal(w.recover, 1);
});
test('#7531 without any tap and no record before: looked at once it is 10 min arriving, ended 10 min after that', async (t) => {
  const later = clock(t), p = one({});
  await sum(p); assert.deepEqual([p.w.detail, p.w.recover], [0, 0]);
  later(10 * MIN + 1000); await sum(p); assert.ok(p.w.detail > 0); assert.equal(p.w.recover, 0);
  const asked = p.w.detail; later(5 * MIN); await sum(p); assert.equal(p.w.detail, asked, 'not asked again within 10 min');
  later(5 * MIN + 1000); await sum(p); assert.equal(p.w.recover, 1);
});
test('#7531 a clock set back never makes a transaction older', async (t) => {
  const later = clock(t), p = one({ minutes: 11 , seen: {} });
  await tap(p); later(-60 * MIN); await tap(p); assert.equal(p.w.recover, 0);
  assert.ok(seenIn(p.L)[T] <= Date.now(), 'not left in the future');
});
test('#7531 ids no longer pending are dropped, at most 200 are kept, and one that is not kept counts as young', async (t) => {
  const later = clock(t), ids = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(64, '0'));
  const p = one({ minutes: 11, rows: ids.map((id) => row(id, true, 1000)), seen: {} });
  await tap(p); assert.equal(Object.keys(seenIn(p.L)).length, 200);
  later(11 * MIN); await tap(p); assert.equal(p.w.recover, 0);
  p.w.rows = [row(T2)]; await tap(p); assert.deepEqual(Object.keys(seenIn(p.L)), [T2]);
});
test('#7531 a new reason noted keeps the first-seen times', async () => {
  const p = one({ minutes: 11 }); const was = seenIn(p.L)[T];
  p.window.ARENA_NOTE_ARRIVING(F, 'exchanged in', 30000); assert.equal(seenIn(p.L)[T], was);
});

// THE PROOF (critic of this change): a federation that stands still or does not answer is never a reason to give a payout up
// a federation as the lock client sees it: `up` false = no answer (accepted false, a machine named is aborted); the transaction itself
// stays submitted and is accepted once the federation goes on. The scan sees only what the consensus has issued
function fedWallet({ held = 868928n, rows = [], scanFails = 0 }) {
  const w = { held, up: true, stalled: 0, recover: 0, scanFails, mach: rows.map((r) => ({ ...r })), txs: new Map(rows.map((r) => [r.txid, { msat: r.msat, done: false }])), orphan: 0n,
    settle() { if (!w.up) return; for (const [id, x] of w.txs) if (!x.done) { x.done = true; const i = w.mach.findIndex((m) => m.txid === id); if (i >= 0) { w.mach.splice(i, 1); w.held += BigInt(x.msat); } else w.orphan += BigInt(x.msat); } },
    warmBlockCount: async () => { if (!w.up) throw new Error('no answer'); return String(count()); },
    balanceMsat: async () => String(w.held), issuingMsat: async () => String(w.mach.reduce((n, x) => n + BigInt(x.msat), 0n)),
    issuingDetail: async () => JSON.stringify(w.mach.map((x) => ({ txid: x.txid, msat: x.msat, accepted: w.up }))),
    recoverStuck: async () => { w.recover++; const n = w.mach.length; if (w.up) w.settle(); else w.mach = []; if (w.scanFails > 0) { w.scanFails--; throw new Error('no 2 guardians served the same recovery items'); } const got = w.orphan; w.held += got; w.orphan = 0n; return JSON.stringify({ ended: n, reissuingMsat: Number(got) }); } };
  return w;
}
for (const scanFails of [0, 1]) test(`#7531 a federation stands still 25 min with a payout on its way, no tap (scan ${scanFails ? 'fails' : 'answers'})`, async (t) => {
  const later = clock(t), w = fedWallet({ rows: [{ txid: T, msat: 5000000 }], scanFails }); w.up = false;
  const p = page([[F, w]]);
  await sum(p); later(10 * MIN + 1000); await sum(p); later(10 * MIN + 1000); await sum(p); await sum(p);
  const said = p.window.ARENA_WALLET_BALANCE.arrivingLine;
  assert.match(said, /does not answer now\. Your sats are kept/); assert.doesNotMatch(said, /lost|will not arrive/);
  w.up = true; w.settle(); await sum(p); later(11 * MIN); await sum(p);
  assert.equal(p.window.ARENA_WALLET_BALANCE.sats, 5868, 'the payout is in the wallet once the federation goes on');
});
test('#7531 the count stands still: never ended in an hour, also not at a tap', async (t) => {
  const later = clock(t), at = count(), p = one({ minutes: 11, rows: [row(T, false)] }); p.w.warmBlockCount = async () => String(at);
  noted(p.L, F, { minutes: 11, rows: p.w.rows });
  const kept = JSON.parse(p.L.getItem('arena.arriving')); kept[key()].counted[T] = at; p.L.setItem('arena.arriving', JSON.stringify(kept));
  for (let i = 0; i < 6; i++) { later(11 * MIN); await sum(p); await tap(p); }
  assert.ok(p.w.detail > 0); assert.equal(p.w.recover, 0);
  p.w.warmBlockCount = async () => String(at + 1); await tap(p); assert.equal(p.w.recover, 0, 'one block is not enough');
  p.w.warmBlockCount = async () => String(at + 2); await tap(p); assert.equal(p.w.recover, 1, 'two blocks on: ended');
});
for (const [what, spoil] of [['thrown', (w) => { w.warmBlockCount = async () => { throw new Error('offline'); }; }], ['not there', (w) => { delete w.warmBlockCount; }],
  ['never answered', (w, L) => { L.unanswered = true; w.warmBlockCount = () => new Promise(() => {}); }],
  ['answered before the rows only', (w) => { let n = 0; w.warmBlockCount = async () => { if (n++ % 2) throw new Error('offline'); return String(count()); }; }]]) {
  test(`#7531 the block count ${what}: nothing is ended at a tap, the times are kept`, async () => {
    const p = one({ minutes: 11, rows: [row(T, false)] }); const was = seenIn(p.L)[T];
    if (what === 'never answered') Object.defineProperty(p.L, 'unanswered', { value: true, writable: true });
    spoil(p.w, p.L); await tap(p); await tap(p);
    assert.equal(p.w.recover, 0); assert.equal(seenIn(p.L)[T], was);
    assert.match(p.window.ARENA_WALLET_BALANCE.arrivingLine, /the federation aaaaaaaa does not answer now\. Your sats are kept; the wallet asks again\./);
    p.w.warmBlockCount = async () => String(count());   // the page's 45 s timer outlives this case
  });
}
test('#7531 full storage, a record without `seen`: the times are kept in the page, ended at a tap', async (t) => {
  const later = clock(t), p0 = store(), w = wallet({ rows: [row(T, false)], back: 31072n });
  noted(p0, F, { minutes: 11, rows: w.rows }); const all = JSON.parse(p0.getItem('arena.arriving')); delete all[key()].seen; delete all[key()].counted; p0.setItem('arena.arriving', JSON.stringify(all));
  const full = { getItem: (k) => p0.getItem(k), removeItem: (k) => p0.removeItem(k), setItem: (k, v) => { if (String(v).length > String(p0.getItem(k) ?? '').length) throw new Error('QuotaExceededError'); p0.setItem(k, v); } };
  const p = page([[F, w]], full); for (let i = 0; i < 3; i++) { await tap(p); later(11 * MIN); }
  assert.equal(w.recover, 1);
});
test('#7531 a stake 5 s old beside old money is not said lost', async () => {
  const at = Date.now(), p = one({ minutes: 11, rows: [row(T), row(T2, false, 500000)], seen: { [T]: at - 11 * MIN, [T2]: at - 5000 } });
  await tap(p); await sum(p); const s = p.window.ARENA_WALLET_BALANCE.arrivingLine;
  assert.match(s, /has not confirmed it yet/); assert.doesNotMatch(s, /will not arrive/);
});
// TODAY (kanban #8384): the page calls recoverStuck without saying which transactions it saw, and the wallet then names every pending output, so a
// stake sent while the second look runs is named too; its change comes back with the next recovery. The wallet here is a stand-in: the case proves
// what the page asks for and when, not what the wallet client does with it. With the new wallet build it is turned round: such a stake is not named.
test('#7531 a stake sent while the SECOND look runs is named with the old money (until kanban #8384)', async () => {
  const p = one({ minutes: 11, rows: [row(T, false)] }), d = p.w.issuingDetail, r = p.w.recoverStuck; let named = [];
  p.w.issuingDetail = async () => { const said = await d(); if (p.w.detail === 2) p.w.rows = [...p.w.rows, row(T2, false)]; return said; };
  p.w.recoverStuck = async (only) => { named = only ?? p.w.rows.map((x) => x.txid); return r(); };
  await tap(p); assert.deepEqual(named, [T, T2]);
});
test('#7531 the scan fails: "still looking", not "lost"; after a reload the second call brings the money', async (t) => {
  const later = clock(t), p = one({ minutes: 11, rows: [row(T, false)] }); const r = p.w.recoverStuck;
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; throw new Error('no 2 guardians served the same recovery items'); };
  await tap(p); await sum(p);
  assert.equal(p.w.recover, 1); let said = p.window.ARENA_WALLET_BALANCE.arrivingLine;
  assert.match(said, /31 sat in federation aaaaaaaa .*still looking for them/); assert.doesNotMatch(said, /lost/);
  const q = page([[F, p.w]], p.L); await tap(q); assert.equal(p.w.recover, 1, 'not within 10 min');
  p.w.recoverStuck = async () => { p.w.recover++; p.w.held += 31072n; return JSON.stringify({ ended: 0, reissuingMsat: 31072 }); };
  later(10 * MIN + 1000); await sum(q);
  assert.equal(p.w.recover, 2); assert.equal(p.w.held, 900000n);
  await sum(q); assert.doesNotMatch(q.window.ARENA_WALLET_BALANCE.arrivingLine, /looking|lost/);
  later(11 * MIN); await sum(q); assert.equal(p.w.recover, 2, 'the mark is gone');
});
test('#7531 "lost" only after the second answered call', async (t) => {
  const later = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  await tap(p); await sum(p); assert.match(p.window.ARENA_WALLET_BALANCE.arrivingLine, /still looking/); assert.doesNotMatch(p.window.ARENA_WALLET_BALANCE.arrivingLine, /lost/);
  later(10 * MIN + 1000); await sum(p); await sum(p);
  assert.equal(p.w.recover, 2); assert.match(p.window.ARENA_WALLET_BALANCE.arrivingLine, /31 sat in federation aaaaaaaa were lost/);
  later(11 * MIN); await sum(p); assert.equal(p.w.recover, 2);
});

// the critic's cases (e0f97f494a): one mark a wallet, a second answer only after the count moved, nothing added twice, reduced at once
const line = (p) => String((p.window.ARENA_WALLET_BALANCE || {}).arrivingLine || '');
const markIn = (L) => (JSON.parse(L.getItem('arena.arriving') || '{}')[key()] || {}).mark;
const never = () => new Promise(() => {});
test('#7531 A the page is reloaded while the first call still waits for the machine: nothing doubled, nothing lost', async (t) => {
  const later = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }); noted(L, F, { minutes: 11, rows: w.rows });
  const p = page([[F, { ...w, recoverStuck: never }]], L); p.window.ARENA_SUM_BALANCES(); await settle(); await settle();
  console.log('A mark after the cut call', JSON.stringify(markIn(L)));
  w.recoverStuck = async () => { w.recover++; const got = w.rows.reduce((n, x) => n + x.msat, 0), ended = w.rows.length; w.held += BigInt(got); w.rows = []; return JSON.stringify({ ended, reissuingMsat: got }); };
  const q = page([[F, w]], L); later(11 * MIN); await sum(q); await sum(q);
  console.log('A after the full fetch', w.recover, String(w.held), JSON.stringify(markIn(L)), '|', line(q)); const one = line(q);
  later(11 * MIN); await sum(q); await sum(q); console.log('A later', w.recover, '|', line(q));
  assert.equal(w.held, 900000n); assert.doesNotMatch(one + line(q), /lost|looking/);
});
test('#7531 B1 the page is reloaded while the fetched notes are being issued: they land, nothing is called lost', async (t) => {
  const later = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }); noted(L, F, { minutes: 11, rows: w.rows }); let cut = false;
  const rec = async () => { w.recover++; const got = w.rows.filter((x) => x.txid).reduce((n, x) => n + x.msat, 0); w.rows = got ? [{ msat: got, accepted: false }] : []; return JSON.stringify({ ended: 1, reissuingMsat: got }); };
  w.recoverStuck = rec;
  const p = page([[F, { ...w, get rows() { return w.rows; }, recoverStuck: async () => { const r = await rec(); cut = true; return r; }, issuingMsat: () => (cut ? never() : w.issuingMsat()) }]], L);
  p.window.ARENA_SUM_BALANCES(); await settle(); await settle(); assert.equal(w.recover, 1);
  w.held += 31072n; w.rows = [];   // the machine lands by itself
  const q = page([[F, w]], L); await sum(q); console.log('B1 landed', String(w.held), JSON.stringify(markIn(L)), '|', line(q)); let all = line(q);
  for (let i = 0; i < 3; i++) { later(11 * MIN); await sum(q); await sum(q); console.log('B1 +11 min', w.recover, '|', line(q)); all += line(q); }
  assert.equal(w.held, 900000n); assert.doesNotMatch(all, /lost|looking/);
});
test('#7531 B2 one read fails while the fetched notes are being issued, no reload', async (t) => {
  const later = clock(t), p = one({ minutes: 11, rows: [row(T, false)] }), w = p.w, iss = w.issuingMsat; let bad = 0;
  w.recoverStuck = async () => { w.recover++; const got = w.rows.reduce((n, x) => n + x.msat, 0); w.rows = []; w.held += BigInt(got); if (got) bad = 9; return JSON.stringify({ ended: 1, reissuingMsat: got }); };
  w.issuingMsat = async () => { if (bad-- > 0) throw new Error('opening again'); return iss(); };
  await tap(p); bad = 0; await sum(p); let all = '';
  for (let i = 0; i < 3; i++) { later(11 * MIN); await sum(p); await sum(p); console.log('B2 +11 min', w.recover, '|', line(p)); all += line(p); }
  assert.equal(w.held, 900000n); assert.doesNotMatch(all, /were lost|looking/);
});
test('#7531 C two phrases in two tabs, one federation: the other tab does not use up the mark', async (t) => {
  const later = clock(t), L = store(), a = wallet({ rows: [row(T, false)] }), b = wallet({ held: 5000n, rows: [] }); noted(L, F, { minutes: 11, rows: a.rows });
  a.recoverStuck = async () => { a.recover++; a.rows = []; throw new Error('no 2 guardians served the same recovery items'); };
  await tap(page([[F, a]], L)); assert.equal(a.recover, 1);   // tab A is closed
  a.recoverStuck = async () => { a.recover++; a.held += 31072n; return JSON.stringify({ ended: 0, reissuingMsat: 31072 }); };
  const q = page([[F, b]], L, B); await sum(q); console.log('C tab B, at once |', line(q));
  for (let i = 0; i < 2; i++) { later(11 * MIN); await sum(q); await sum(q); console.log('C tab B +11 min', b.recover, '|', line(q), JSON.stringify(markIn(L))); }
  const p = page([[F, a]], L); await sum(p); later(11 * MIN); await sum(p); await sum(p);
  console.log('C tab A again', a.recover, String(a.held)); assert.equal(a.held, 900000n, "tab A's money is fetched"); assert.doesNotMatch(line(q), /lost/);
});
test('#7531 D the count stands still after the first call: not called lost, and fetched once the federation goes on', async (t) => {
  const later = clock(t), w = fedWallet({ rows: [{ txid: T, msat: 5000000 }] }), L = store(); noted(L, F, { minutes: 60, rows: [row(T)] });
  let at = count(), halted = true; w.warmBlockCount = async () => String(halted ? at : count());
  w.issuingDetail = async () => JSON.stringify(w.mach.map((x) => ({ txid: x.txid, msat: x.msat, accepted: !halted })));
  const settleFed = w.settle; w.settle = () => { if (!halted) settleFed(); };
  const rs = w.recoverStuck; w.recoverStuck = async () => { if (halted) w.mach = []; return rs(); };
  const p = page([[F, w]], L); await sum(p); await sum(p); console.log('D call 1', w.recover, '|', line(p));
  later(11 * MIN); await sum(p); await sum(p); const said = line(p); console.log('D +11 min', w.recover, '|', said);
  halted = false; w.settle(); for (let i = 0; i < 4; i++) { later(11 * MIN); await sum(p); }
  console.log('D goes on', w.recover, String(w.held), String(w.orphan)); assert.doesNotMatch(said, /lost/); assert.equal(w.held, 5868928n);
});
test('#7531 two phrases on one federation: each keeps its own mark and words; no phrase or a pocket keeps nothing', async (t) => {
  const later = clock(t), L = store(), fail = (w) => { w.recoverStuck = async () => { w.recover++; w.rows = []; throw new Error('scan'); }; return w; };
  const a = fail(wallet({ rows: [row(T, false)] })), b = fail(wallet({ rows: [row(T2, false, 5000000)] }));
  noted(L, F, { minutes: 11, rows: a.rows }); await tap(page([[F, a]], L));
  const all = JSON.parse(L.getItem('arena.arriving'));
  all[key(F, B)] = { why: 'change', sinceMs: Date.now() - 11 * MIN, etaMs: 0, sats: 31, held: 0, seen: { [T2]: Date.now() - 11 * MIN }, counted: { [T2]: count() - 2 } }; L.setItem('arena.arriving', JSON.stringify(all));
  const q = page([[F, b]], L, B); await tap(q); await sum(q);
  const kept = () => JSON.parse(L.getItem('arena.arriving'));
  assert.deepEqual([kept()[key()].mark.msat, kept()[key(F, B)].mark.msat], [31072, 5000000]);
  assert.match(line(q), /^5,000 sat in federation aaaaaaaa /); assert.doesNotMatch(line(q), /31 sat/);
  assert.ok(!L.getItem('arena.arriving').includes('01'.repeat(32)), 'never the phrase');
  assert.ok(forgetPhrase(L, '01'.repeat(32)) >= 1, 'delete of the account');
  assert.equal(kept()[key()], undefined); assert.equal(kept()[key(F, B)].mark.msat, 5000000);
  const M = store(), c = fail(wallet({ rows: [row(T, false)] })); noted(M, F, { minutes: 11, rows: c.rows });
  const r = page([[F, c]], M, null); await tap(r); later(11 * MIN); await tap(r); assert.ok(!M.getItem('arena.arriving')?.includes('mark'));
});
test('#7531 a call that throws every time: after 6 in a row, once an hour', async (t) => {
  const later = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; throw new Error('scan'); };
  for (let i = 0; i < 6; i++) { await sum(p); await tap(p); later(11 * MIN); }
  assert.equal(p.w.recover, 6);
  await sum(p); await tap(p); assert.equal(p.w.recover, 6, 'not after 11 min');
  later(50 * MIN); await sum(p); await tap(p); assert.equal(p.w.recover, 7); assert.match(line(p), /still looking/);
});
test('#7531 words of a standing federation over an hour: one sentence, named as silent, never lost', async (t) => {
  const later = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; throw new Error('scan'); };
  await tap(p); p.w.warmBlockCount = async () => { throw new Error('offline'); };
  for (let i = 0; i < 6; i++) { later(11 * MIN); await tap(p); await sum(p); }
  assert.equal(p.w.recover, 1);
  assert.equal(line(p), '31 sat in federation aaaaaaaa are not in your balance yet: the federation does not answer now. Your sats are kept; the wallet asks again.');
});

test('#7531 a second tab, another phrase, same federation, nothing arriving: the first is still ended', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)], back: 31072n }), w2 = wallet({ rows: [] });
  const a = page([[F, w]], L, A), b = page([[F, w2]], L, B);
  for (let i = 0; i < 40; i++) { await sum(a); await sum(b); fwd(MIN); }
  assert.equal(w.recover, 1);
});
// the record of a page before this one: one row a federation, whichever phrase wrote it
const shared = (L, rest) => L.setItem('arena.arriving', JSON.stringify({ [f16(F)]: { why: 'change', sinceMs: Date.now() - 11 * MIN, etaMs: 0, sats: 31, held: 0, ...rest } }));
const mine = (L, phrase = A) => JSON.parse(L.getItem('arena.arriving') || '{}')[key(F, phrase)];
test('#7531 another phrase signs in: neither the sentence nor the credit of the first one\'s record', async () => {
  const L = store(), truth = 'the federation aaaaaaaa does not know transaction bbbbbbbb, so 31 sat will not arrive and are not in your balance.';
  shared(L, { truth });
  const b = page([[F, wallet({ rows: [row(T2, true)] })]], L, B); await b.window.ARENA_SUM_BALANCES();
  assert.doesNotMatch(b.window.ARENA_WALLET_BALANCE.arrivingLine, /bbbbbbbb/);
  shared(L, { truth }); const c = page([[F, wallet({ rows: [] })]], L, B), credited = []; c.window.ARENA_MONEY_ALERT.credited = (m) => credited.push(String(m)); await sum(c);
  assert.deepEqual(credited, []);
});
test('#7531 the old shared record is taken over once by the wallet whose amounts it names, not its sentence; after 2 days it goes', async () => {
  const L = store(), at = Date.now() - 11 * MIN; shared(L, { held: 868, truth: 'an old sentence', sinceMs: at });
  const p = page([[F, wallet({ rows: [row(T)] })]], L); await p.window.ARENA_SUM_BALANCES();
  // amounts as the page reads them: arriving 31 sat, 899 sat in all
  const x = p.window.ARENA_WALLET_BALANCE.parts[0]; shared(L, { sats: x.arriving, held: x.sats, truth: 'an old sentence', sinceMs: at });
  await p.window.ARENA_SUM_BALANCES();
  assert.deepEqual([mine(L).sinceMs, mine(L).truth, JSON.parse(L.getItem('arena.arriving'))[f16(F)]], [at, undefined, undefined]);
  const M = store(); shared(M, { sats: 5, sinceMs: Date.now() - 2 * 24 * 60 * MIN - MIN });
  await page([[F, wallet({ rows: [row(T)] })]], M).window.ARENA_SUM_BALANCES();
  assert.equal(JSON.parse(M.getItem('arena.arriving'))[f16(F)], undefined);
});
test('#7531 the old shared record is taken over at the look when its sentence names a pending transaction', async () => {
  const L = store(); shared(L, { truth: 'the federation aaaaaaaa does not know transaction bbbbbbbb, so 31 sat will not arrive.' }); const at = JSON.parse(L.getItem('arena.arriving'))[f16(F)].sinceMs;
  const p = page([[F, wallet({ rows: [row(T)] })]], L); await tap(p);
  assert.equal(mine(L).sinceMs, at); assert.equal(JSON.parse(L.getItem('arena.arriving'))[f16(F)], undefined);
});
test('#7531 no phrase: the record lives in this page only, and is still ended', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)], back: 31072n }), p = page([[F, w]], L, null);
  for (let i = 0; i < 40; i++) { await sum(p); fwd(MIN); }
  assert.equal(w.recover, 1); assert.equal(L.getItem('arena.arriving'), '{}');
});
const land = (w) => { for (const x of w.rows) w.held += BigInt(x.msat); w.rows = []; };
for (const how of ['answers 0', 'throws']) test('#7531 unknown at both looks, accepted after all, lands: nothing is called lost; recoverStuck ' + how, async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  let n = 0; p.w.recoverStuck = async () => { p.w.recover++; if (n++ === 0) { land(p.w); if (how === 'throws') throw new Error('no 2 guardians served the same recovery items'); return JSON.stringify({ ended: 1, reissuingMsat: 0 }); } return JSON.stringify({ ended: 0, reissuingMsat: 0 }); };
  await tap(p); const said = [line(p)];
  for (let i = 0; i < 3; i++) { fwd(11 * MIN); await tap(p); await sum(p); said.push(line(p)); }
  assert.equal(p.w.held, 900000n, 'the sats are in the wallet'); assert.doesNotMatch(said.join('|'), /lost|could not be followed/); assert.doesNotMatch(said.at(-1), /not in your balance/);
});
// two calls, both answer that the federation holds nothing; `first` happens in the wallet during the first one
async function twice(t, { rows = [row(T, false)], first = () => {}, back = 0 } = {}) {
  const fwd = clock(t), p = one({ minutes: 11, rows }); let n = 0;
  p.w.recoverStuck = async () => { p.w.recover++; if (n++ === 0) { first(p.w); p.w.rows = []; return JSON.stringify({ ended: rows.length, reissuingMsat: back }); } return JSON.stringify({ ended: 0, reissuingMsat: 0 }); };
  await tap(p); fwd(11 * MIN); await tap(p); await sum(p);
  return { p, said: line(p), calls: p.w.recover };
}
test('#7531 the balance rose by money that fits no transaction: not "lost", the mark ends', async (t) => {
  const { p, said } = await twice(t, { first: (w) => { w.held += 5000n; } });
  assert.match(said, /31 sat could not be followed to the end: they may have arrived already\./); assert.doesNotMatch(said, /were lost/); assert.equal(markIn(p.L), undefined);
});
test('#7531 one landed while the other one\'s reissue is still being issued: the landed one is not called lost', async (t) => {
  const { said } = await twice(t, { rows: [row(T, false), row(T2, false, 40000)], back: 40000,
    first: (w) => { w.held += 31072n; w.issuingMsat = async () => '40000'; } });
  assert.doesNotMatch(said, /lost|31 sat/);
});
test('#7531 the page is reloaded while the call that landed it waits: not "lost"', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }); noted(L, F, { minutes: 11, rows: w.rows });
  w.recoverStuck = () => { w.recover++; land(w); return new Promise(() => {}); };
  const first = page([[F, w]], L); await first.window.ARENA_SUM_BALANCES(); first.window.ARENA_ARRIVING_CHECK(); await settle();
  w.recoverStuck = async () => { w.recover++; return JSON.stringify({ ended: 0, reissuingMsat: 0 }); };
  const p = page([[F, w]], L), said = [];
  for (let i = 0; i < 3; i++) { fwd(11 * MIN); await sum(p); await tap(p); said.push(line(p)); }
  assert.doesNotMatch(said.join('|'), /were lost/); assert.equal(markIn(L), undefined);
});
test('#7531 a marked transaction seen accepted at a later look leaves the mark with its msat', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false), row(T2, false, 5000000)] });
  p.w.recoverStuck = async () => { p.w.recover++; throw new Error('scan'); };
  await tap(p); assert.equal(markIn(p.L).msat, 5031072);
  p.w.rows = [row(T, true)]; fwd(MIN); await tap(p);
  assert.deepEqual([markIn(p.L).msat, markIn(p.L).tx], [5000000, { [T2]: 5000000 }]);
});
test('#7531 a call that never answers: the other federation is still looked at, that one is not called again', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }), g = wallet({ rows: [row(T2, false)], back: 31072n });
  noted(L, F, { minutes: 11, rows: w.rows }); noted(L, G, { minutes: 11, rows: g.rows }); w.recoverStuck = () => { w.recover++; return new Promise(() => {}); };
  const p = page([[F, w], [G, g]], L); p.window.ARENA_ARRIVING_CHECK(); await sum(p);
  for (let i = 0; i < 20; i++) { fwd(11 * MIN); await sum(p); p.window.ARENA_ARRIVING_CHECK(); await settle(); }
  assert.deepEqual([w.recover, g.recover], [1, 1]); assert.equal(markIn(p.L).fails, 1);
});
// a call that is given up after 120 s and answers later
async function hung(t) {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] }), call = {};
  p.w.recoverStuck = () => { p.w.recover++; return new Promise((ok, no) => { call.ok = ok; call.no = no; }); };
  await sum(p); assert.equal(p.w.recover, 1);
  fwd(MIN); await sum(p); assert.match(line(p), /fetching them back/, 'open for 1 min');
  fwd(MIN + 1000); await sum(p); await sum(p);
  assert.match(line(p), /still looking/, 'given up at the next re-read'); assert.equal(markIn(p.L).fails, 1);
  return { fwd, p, call };
}
test('#7531 the late answer of a given-up call is taken once: mark, history row, balance', async (t) => {
  const { fwd, p, call } = await hung(t);
  // seen accepted while the call is open: the mark is that call's to change
  p.w.rows = [row(T, true)]; fwd(11 * MIN); await tap(p); await sum(p);
  assert.deepEqual([markIn(p.L).msat, p.w.recover], [31072, 1]);
  p.w.rows = []; p.w.held += 31072n; call.ok(JSON.stringify({ ended: 1, reissuingMsat: 31072 })); await settle(); await sum(p);
  assert.deepEqual((p.window.ROWS || []).map((r) => [r.kind, r.msat]), [['returned', 31072]]);
  assert.equal(markIn(p.L), undefined); assert.equal(p.window.ARENA_WALLET_BALANCE.sats, 900); assert.doesNotMatch(line(p), /aaaaaaaa|lost/);
  fwd(11 * MIN); await tap(p); await sum(p); assert.deepEqual([p.w.recover, p.window.ROWS.length], [1, 1]);
});
test('#7531 the late failure of a given-up call is not counted again, and the federation is called again after it', async (t) => {
  const { fwd, p, call } = await hung(t);
  p.w.rows = []; call.no(new Error('scan')); await settle();
  assert.equal(markIn(p.L).fails, 1);
  p.w.recoverStuck = async () => { p.w.recover++; return JSON.stringify({ ended: 0, reissuingMsat: 0 }); };
  fwd(11 * MIN); await tap(p); await sum(p); assert.equal(p.w.recover, 2);
});
test('#7531 other money arriving beside a mark keeps a sentence', async () => {
  const L = store(), w = wallet({ rows: [row(T2, true, 500000)] }), all = {}; all[key()] = { mark: { msat: 28000, atMs: Date.now(), count: count(), answered: 1, fails: 0, txids: [T], got: 3000 } };
  L.setItem('arena.arriving', JSON.stringify(all)); const p = page([[F, w]], L); await sum(p); const l = line(p);
  assert.match(l, /500 sat arriving: /); assert.match(l, /28 sat in federation aaaaaaaa are not in your balance yet/);
});
test('#7531 only the mark\'s own money on its way: one sentence, and two once other money arrives after the answer', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] }), call = {};
  p.w.recoverStuck = () => { p.w.recover++; return new Promise((ok) => { call.ok = ok; }); };
  await sum(p); await sum(p);
  assert.equal(line(p), '31 sat in federation aaaaaaaa: the wallet is fetching them back.');
  p.w.rows = [row(T2, true, 500000)]; call.ok(JSON.stringify({ ended: 1, reissuingMsat: 0 })); await settle(); await sum(p);
  assert.match(line(p), /500 sat arriving: /); assert.match(line(p), /31 sat in federation aaaaaaaa are not in your balance yet/);
});

// the second critic: "lost" only when it is sure, and missing sats are never passed over in silence
const zero = JSON.stringify({ ended: 0, reissuingMsat: 0 });
const later2 = async (p, fwd, n = 3) => { const said = []; for (let i = 0; i < n; i++) { fwd(11 * MIN); await tap(p); await sum(p); said.push(line(p)); } return said; };
test('#7531 two tabs, one phrase: the other tab fetched it back, this one does not call it lost', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }); noted(L, F, { minutes: 11, rows: w.rows });
  w.recoverStuck = async () => { w.recover++; w.rows = []; if (w.recover === 2) { w.held += 31072n; return JSON.stringify({ ended: 0, reissuingMsat: 31072 }); } return zero; };
  const b = page([[F, w]], L); await tap(b); const a = page([[F, w]], L); await sum(a);
  fwd(11 * MIN); await tap(a); await sum(a); assert.equal(w.recover, 2); assert.equal(w.held, 900000n); assert.equal(markIn(L), undefined);
  await sum(b); await tap(b); await sum(b); const said = [line(b), ...await later2(b, fwd)];
  assert.doesNotMatch(said.join('|'), /not in your balance|were lost/);
});
test('#7531 two tabs: a given-up call answers after the other tab finished, the mark does not come back', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }); noted(L, F, { minutes: 11, rows: w.rows }); let ok;
  const w1 = { ...w, recoverStuck: () => new Promise((r) => { ok = r; }), balanceMsat: async () => String(w.held), issuingDetail: async () => JSON.stringify(w.rows), issuingMsat: async () => w.issuingMsat() };
  const a = page([[F, w1]], L); await sum(a); fwd(2 * MIN + 1000); await sum(a); assert.equal(markIn(L).fails, 1);
  w.rows = []; w.held += 31072n; w.recoverStuck = async () => { w.recover++; return w.recover === 1 ? JSON.stringify({ ended: 0, reissuingMsat: 31072 }) : zero; };
  const b = page([[F, w]], L); fwd(11 * MIN); await tap(b); await sum(b); assert.equal(markIn(L), undefined);
  w.held -= 31072n; /* the player spent it before the late answer */ ok(zero); await settle(); await sum(b);
  const back = markIn(L); const said = [line(b), ...await later2(b, fwd)];
  assert.equal(back, undefined); assert.doesNotMatch(said.join('|'), /were lost|not in your balance/);
});
test('#7531 other money comes in during the call and the 31 are lost: a word is still said', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; if (p.w.recover === 1) p.w.held += 500000n; return zero; };
  await tap(p); await sum(p); const said = [line(p), ...await later2(p, fwd)];
  assert.match(said.join('|'), /31 sat/);
});
test('#7531 it landed during the call while a stake of 100 left: not called lost', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; if (p.w.recover === 1) p.w.held += 31072n - 100000n; return zero; };
  await tap(p); await sum(p); const said = await later2(p, fwd);
  assert.doesNotMatch(said.join('|'), /were lost/);
});
test('#7531 40 of 71 came back while a stake change of 60 is issuing: the other 31 stay named', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false), row(T2, false, 40000)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; if (p.w.recover === 1) { p.w.held += 40000n; p.w.rows = [row('ee'.repeat(32), true, 60000)]; return JSON.stringify({ ended: 2, reissuingMsat: 40000 }); } return zero; };
  await tap(p); await sum(p);
  assert.equal(markIn(p.L)?.msat, 31072);
});
test('#7531 the word "lost" is still there after a reload, for 2 days', async (t) => {
  const fwd = clock(t), p = one({ minutes: 11, rows: [row(T, false)] });
  p.w.recoverStuck = async () => { p.w.recover++; p.w.rows = []; return zero; };
  await tap(p); await later2(p, fwd); assert.match(line(p), /were lost/);
  const q = page([[F, p.w]], p.L); await tap(q); await sum(q); assert.match(line(q), /31 sat/);
  fwd(2 * 24 * 60 * MIN); await sum(q); assert.doesNotMatch(line(q), /31 sat/, 'it ends after 2 days');
  assert.equal(JSON.parse(p.L.getItem('arena.arriving'))[key()], undefined, 'and leaves nothing behind');
});
test('#7531 two federations lose: both are said', async (t) => {
  const fwd = clock(t), L = store(), w = wallet({ rows: [row(T, false)] }), g = wallet({ rows: [row(T2, false, 50000)] });
  for (const x of [w, g]) x.recoverStuck = async () => { x.recover++; x.rows = []; return zero; };
  noted(L, F, { minutes: 11, rows: w.rows }); noted(L, G, { minutes: 11, rows: g.rows });
  const p = page([[F, w], [G, g]], L); await tap(p); await later2(p, fwd); assert.match(line(p), /31 sat/); assert.match(line(p), /50 sat/);
});
test('#7531 full storage refuses the last word: this page says it all the same', async (t) => {
  const fwd = clock(t), p0 = store(), w = wallet({ rows: [row(T, false)] }); noted(p0, F, { minutes: 11, rows: w.rows });
  const full = { getItem: (k) => p0.getItem(k), removeItem: (k) => p0.removeItem(k), setItem: (k, v) => { if (String(v).length > String(p0.getItem(k) ?? '').length) throw new Error('QuotaExceededError'); p0.setItem(k, v); } };
  w.recoverStuck = async () => { w.recover++; w.rows = []; return zero; };
  const p = page([[F, w]], full); await tap(p); const said = await later2(p, fwd);
  assert.match(said.at(-1), /31 sat in federation aaaaaaaa were lost/);
});
