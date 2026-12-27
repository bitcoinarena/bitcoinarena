// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO EMERGENCY GRID BESIDE A DAY THAT RUNS (kanban #6654, testnet4 2026-12-22). A seat's GET /rounds?next=1 names the next round or two of a series, and the duty keeps the
// answer 10 min. Measured against the clock of each pass, a day of a round a minute read "drawn on 0 of 0 seats" as soon as those rounds had started, and seats posted
// Rock Paper Scissors emergency grids at 03:44Z, 09:48Z and 17:51Z beside a day every seat listed. A day without rounds must still get its grid as fast as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dayStartMs, itemTag, dayMarkersOf } from '../../arena-protocol/src/duty.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const H = 3600000, MIN = 60000, SLOT = 20802, T0 = dayStartMs(SLOT), T1 = T0 + 24 * H;   // the duty day SLOT; its target day starts at T1
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const orderOf = (slot) => dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot, entries: ENTRIES });
const ORDER = orderOf(SLOT), RUNNING = orderOf(SLOT + 1);   // who posted the day; who watches it while it runs (the pass's own slot gives the rank)
const GAME = '94'.repeat(32), DEV = 'ab'.repeat(32), ITEM = 'rps-day';
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
// another node's publication of the day: a day marker 'D' and one published series, in a block at T0 + 2 h
const markerScript = (slot, tag) => { const b = Buffer.alloc(14); b[0] = 0x6a; b[1] = 12; b.write('ARND', 2, 'latin1'); b.writeUInt32BE(slot, 6); Buffer.from(tag).copy(b, 10); return b.toString('hex'); };
const out = (script) => `0000000000000000${(script.length / 2).toString(16).padStart(2, '0')}${script}`;
const RAW = fromHex(`0200000001${'11'.repeat(32)}00000000` + `00ffffffff02${out(markerScript(SLOT, itemTag(ITEM)))}${out(`6a2441524e53${'aa'.repeat(32)}`)}00000000`);

// tomorrow is posted by another node too, as on an ordinary day
const RAW2 = fromHex(`0200000001${'33'.repeat(32)}00000000` + `00ffffffff02${out(markerScript(SLOT + 1, itemTag(ITEM)))}${out(`6a2441524e53${'cc'.repeat(32)}`)}00000000`);
const EMERG = `0200000001${'22'.repeat(32)}00000000` + `00ffffffff02${out(markerScript(SLOT, itemTag(`${ITEM}-emergency`)))}${out(`6a2441524e53${'bb'.repeat(32)}`)}00000000`;
/** The rounds a seat answers at `t` to next=1: per grid of `periodMs` the one still open for entry, with the one that closed before it. */
const listed = (t, { periodMs, entryAfterStartMs = 0, untilMs = Infinity, beforeMs = 0 }) => {
  const first = Math.max(T1 - 24 * H, Math.ceil((t - entryAfterStartMs + 15000) / periodMs) * periodMs), rows = [];
  for (const start of [first - periodMs, first]) if (start >= beforeMs && start < untilMs) rows.push({ id: `r${start}`, startTime: new Date(start).toISOString(), entryCloseMs: String(start + entryAfterStartMs),
    game: { id: GAME }, committee: { drawn: { game: [], settlement: [] }, drawnCount: { game: 9, settlement: 9 }, seated: { game: true, settlement: true } } });
  return { nowMs: String(t), rounds: rows };
};

function world({ startMs, rounds, seats = 4, rank = 0, upgradeDay = null, publishFails = () => false, onFetch = () => {}, pool = () => [], catalog = null, onCatalog = () => {}, draws = [GAME, 18] }) {
  const w = { t: startMs, published: [], said: [], reads: 0 };
  const firstHeight = 1000, all = [];
  for (let t = T0 - 40 * H, i = 0; t <= T1 + 26 * H; t += 10 * MIN, i++) all.push({ header: header(Math.floor(t / 1000), i), transactions: t === T0 + 2 * H ? [RAW] : t === T1 + 6 * H ? [RAW2] : [], t });
  const chainNow = () => all.filter((b) => b.t <= w.t);
  w.duty = createDayDuty({
    game: 'rps', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(RUNNING[rank])]), dir: mkdtempSync(join(tmpdir(), 'duty-6654-')), ...(upgradeDay ? { upgradeDay } : {}),
    chain: { view: async () => ({ blocks: chainNow(), firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => Array.from({ length: seats }, (_, i) => `http://s${i}`) },
    chainCall: async (m, p) => { if (m === 'getrawmempool') return pool(w.t); if (m === 'getrawtransaction') return EMERG; if (m === 'getblockhash') return `hash-${p[0]}`; if (m === 'getblockcount') return firstHeight + chainNow().length - 1; throw new Error(`no ${m}`); },
    walletRpc: async (m) => { if (m === 'gettransaction') return { confirmations: 20 }; throw new Error(`no ${m}`); },
    gridBase: async () => { const tip = firstHeight + chainNow().length - 1; return { ok: true, fields: { gameId: fromHex(draws[0]) }, periodMs: 60000, version: draws[1], id: draws[0], censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }; },
    openGrid: async (kind, o2) => { if (publishFails(w.t)) throw new Error('the wallet did not answer'); const tag = toHex(o2.extraOutputs[0].script.subarray(10, 14)); w.published.push({ t: w.t, gameId: toHex(kind.fields.gameId), upgrade: !!kind.upgrade, emergency: tag === toHex(itemTag(`${ITEM}-emergency`)), slot: new DataView(o2.extraOutputs[0].script.buffer, o2.extraOutputs[0].script.byteOffset).getUint32(6, false) });
      const n = String(w.published.length); return { ok: true, txid: n.padStart(64, 'e'), series: [n.padStart(64, 'c')], lines: ['line'], rounds: o2.slots }; },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => ['33'.repeat(32)],
    seatCatalog: async () => { onCatalog(w); return catalog || new Map([[GAME, { id: GAME, name: 'rock-paper-scissors', version: 18, dev: DEV }]]); }, devOf: { rps: DEV },
    fetchFn: async (u) => { w.reads++; const i = Number(/s(\d+)\//.exec(u)[1]); onFetch(w, i); const got = rounds(w.t, i); if (!got) throw new Error('fetch failed'); return new Response(JSON.stringify(got), { status: 200, headers: { 'content-type': 'application/json' } }); },
    canPay: async () => ({ ok: true }), now: () => w.t, say: (l) => w.said.push({ t: w.t, ...l }), seriesInfoOf: async (id) => ({ gameId: GAME, creator: toHex(ORDER[0]), firstCloseMs: (String(id).startsWith('cc') ? T1 + 24 * H : T1) + 80000 }),
  });
  w.emergencies = () => w.published.filter((p) => p.emergency && p.slot === SLOT);
  w.states = () => w.said.filter((l) => l.dutyStatus && l.day === new Date(T1).toISOString().slice(0, 10)).map((l) => l.state);
  w.run = async (untilMs, everyMs = MIN) => { for (; w.t <= untilMs; w.t += everyMs) await w.duty.look(); };
  return w;
}
const RPS = { periodMs: 60000, entryAfterStartMs: 80000 }, NB = { periodMs: 90000, entryAfterStartMs: 45000 }, UPDOWN = { periodMs: 900000 };

test('#6654 the publication used here is read as the day\'s marker', () => {
  const m = dayMarkersOf(parseTransaction(RAW));
  assert.equal(m.length, 1); assert.equal(m[0].slot, SLOT);
});

for (const [name, grid] of [['a round a minute', RPS], ['a round every 1.5 min', NB], ['a round every 15 min', UPDOWN]])
  test(`#6654 ${name}, listed by every seat: drawable on every pass of an hour, whatever the age of the kept answer, and no emergency grid`, async () => {
    const w = world({ startMs: T1 + 10 * H + 7000, rounds: (t) => listed(t, grid) });
    await w.run(T1 + 11 * H + 7000);
    assert.equal(w.emergencies().length, 0, JSON.stringify(w.emergencies()));
    assert.deepEqual([...new Set(w.states())], ['drawable']);
    assert.ok(w.reads <= 4 * 7, `the seats are asked every 10 min, not every pass: ${w.reads} reads of 4 seats`);
  });

test('#6654 a day no seat lists a round of gets its grid at the same pass as before: at once at rank 0, after its wait at rank 1', async () => {
  const w = world({ startMs: T1 + 10 * H, rounds: (t) => ({ nowMs: String(t), rounds: [] }) });
  await w.run(T1 + 10 * H + 5 * MIN);
  assert.equal(w.emergencies().length, 1); assert.equal(w.emergencies()[0].t, T1 + 10 * H);
  const w1 = world({ startMs: T1 + 10 * H, rounds: (t) => ({ nowMs: String(t), rounds: [] }), rank: 1 });
  await w1.run(T1 + 10 * H + 25 * MIN);
  assert.equal(w1.emergencies().length, 1); assert.equal(w1.emergencies()[0].t, T1 + 10 * H + guard.emergencyWaitMs(1));
});

test('#6654 rounds that come up while the wait runs: the seats are asked once more and nothing is posted', async () => {
  const from = T1 + 10 * H, w = world({ startMs: from, rank: 1, rounds: (t) => (t < from + 15 * MIN ? { nowMs: String(t), rounds: [] } : listed(t, RPS)) });
  await w.run(from + 40 * MIN);
  assert.equal(w.emergencies().length, 0);
});

test('#6654 seats that answer nothing post nothing, also when they fall silent while the wait runs', async () => {
  const none = world({ startMs: T1 + 10 * H, rounds: () => null });
  await none.run(T1 + 11 * H);
  assert.equal(none.emergencies().length, 0);
  // the seats listed no round, and are gone when the grid falls due
  const from = T1 + 10 * H, gone = world({ startMs: from, rank: 1, rounds: (t) => (t < from + 15 * MIN ? { nowMs: String(t), rounds: [] } : null) });
  await gone.run(from + 45 * MIN);
  assert.equal(gone.emergencies().length, 0);
});

test('#6654 the read before the posting is made once per 10 min, not every pass, when the posting itself fails', async () => {
  const asks = [], w = world({ startMs: T1 + 10 * H, rank: 1, publishFails: (t) => { asks.push(t); return true; }, rounds: (t) => ({ nowMs: String(t), rounds: [] }) });
  await w.run(T1 + 11 * H);
  assert.ok(asks.length >= 4, 'the posting is tried again, in this rank\'s turns');
  assert.equal(w.said.filter((l) => l.dutyDay === 'EMERGENCY DUE' || l.dutyDay === 'EMERGENCY NOT POSTED').length, 2, 'said once per reason (kanban #7678)');
  const tried = asks.map((t) => Math.floor(t / (3 * MIN)) % 5);
  assert.deepEqual([...new Set(tried.slice(1))], [1], 'five nodes, a turn of 3 min each: rank 1 only in its own');
  assert.ok(w.reads <= 4 * 12, `${w.reads} reads of 4 seats in an hour`);
});

test('#6654 a day that has just begun is judged by the answer from before midnight', async () => {
  const w = world({ startMs: T1 - 5 * MIN, rounds: (t) => (t < T1 ? { nowMs: String(t), rounds: listed(T1 + 70000, RPS).rounds } : listed(t, RPS)) });
  await w.run(T1 + 30 * MIN);
  assert.equal(w.emergencies().length, 0, JSON.stringify(w.states()));
  assert.deepEqual([...new Set(w.states())], ['drawable']);
  // and the last rounds of the day before are not this day's
  const y = world({ startMs: T1 + 1000, rounds: (t) => listed(t, { ...RPS, untilMs: T1 }) });
  await y.run(T1 + 5 * MIN);
  assert.equal(y.emergencies().length, 1);
});

test('#6654 rounds that stop in mid-day: the grid goes out, at most 10 min after the last one', async () => {
  const stop = T1 + 10 * H + 3 * MIN, w = world({ startMs: T1 + 10 * H, rounds: (t) => listed(t, { ...RPS, untilMs: stop }) });
  await w.run(stop + 40 * MIN);
  assert.equal(w.emergencies().length, 1);
  assert.ok(w.emergencies()[0].t <= stop + 80000 + 11 * MIN, `posted ${(w.emergencies()[0].t - stop) / MIN} min after the last start`);
});

test('#6654 a named upgrade day reads the same count: its newest version runs, no upgrade grid', async () => {
  const w = world({ startMs: T1 + 10 * H, rounds: (t) => listed(t, RPS), upgradeDay: [guard.upgradeDaySetting(`rps:${new Date(T1).toISOString().slice(0, 10)}`, NETWORK_ID_TESTNET4)] });
  await w.run(T1 + 10 * H + 30 * MIN);
  assert.equal(w.emergencies().length, 0);
  assert.deepEqual([...new Set(w.said.filter((l) => l.dutyDay === 'upgrade day not posted').map((l) => l.why))], ['the newest version\'s rounds of it are drawn on the seats']);
});

// THE CRITIC'S CASES (kanban #6654, second round)
const B = T1 + 10 * H, NEWER = '95'.repeat(32), empty = (t) => ({ nowMs: String(t), rounds: [] });
const TWO = new Map([[GAME, { id: GAME, name: 'rock-paper-scissors', version: 18, dev: DEV }], [NEWER, { id: NEWER, name: 'rock-paper-scissors', version: 19, dev: DEV }]]);
// GET /rounds?next=1 as server.js cutPerSeries cuts it: one round closing > 30 s ahead, one closed and not over, every one closing within 120 s; `seated` as the door says it
const cut = (t, { periodMs, entryAfterStartMs = 0, endMs = periodMs }, seated) => {
  const rows = []; let open = 0, closed = 0;
  for (let s = Math.floor((t - 2 * H) / periodMs) * periodMs; s < t + 3 * H; s += periodMs) {
    if (s < T1 || s >= T1 + 24 * H || s + Math.max(endMs, entryAfterStartMs) <= t) continue;
    const close = s + entryAfterStartMs, roomy = t + 30000 < close, n = roomy ? open : closed;
    if (n >= 1 && !(roomy && close <= t + 120000)) continue;
    if (roomy) open++; else closed++;
    rows.push({ id: `r${s}`, startTime: new Date(s).toISOString(), entryCloseMs: String(close), game: { id: GAME },
      committee: { drawn: { game: [], settlement: [] }, drawnCount: { game: 9, settlement: 9 }, seated: { game: seated(s, t), settlement: seated(s, t) } } });
  }
  return { nowMs: String(t), rounds: rows };
};

test('#6654 another node\'s emergency grid that comes up while the seats are asked again: no second one', async () => {
  // one peer hangs a minute on every read
  const mk = (from) => world({ startMs: B, rank: 1, rounds: empty, onFetch: (w, i) => { if (i === 3) w.t += 60000; }, pool: (t) => (t >= from ? ['f1'.repeat(32)] : []) });
  const alone = mk(Infinity); await alone.run(B + 40 * MIN);
  assert.equal(alone.emergencies().length, 1);
  const beside = mk(alone.emergencies()[0].t - 30000); await beside.run(B + 40 * MIN);
  assert.equal(beside.emergencies().length, 0);
});

test('#6654 an answer read anew inside the pass is counted, not only kept', async () => {
  let slow = false;   // GET /games takes 20 s once: the kept answer runs out between the count and the posting
  const w = world({ startMs: B, rank: 1, rounds: (t) => (t < B + 15 * MIN ? empty(t) : listed(t, RPS)), onCatalog: (x) => { if (slow) { slow = false; x.t += 20000; } } });
  await w.duty.look(); w.t = B + 10 * MIN + 1000; await w.duty.look(); w.t = B + 20 * MIN; slow = true; await w.duty.look();
  assert.equal(w.emergencies().length, 0);
});

test('#6654 one seat lists a newer version the census does not draw: no second grid of the version that runs', async () => {
  const w = world({ startMs: B, rounds: (t) => listed(t, RPS), catalog: TWO });
  await w.run(B + 1 * H);
  assert.equal(w.emergencies().length, 0, JSON.stringify(w.emergencies()));
  assert.ok(w.said.filter((l) => l.dutyDay === 'EMERGENCY NOT NEEDED').length <= 7, 'asked at most every 10 min');
  // the running version stops: its grid goes out as fast as with one version listed
  const stop = B + 30 * MIN, s = world({ startMs: B, rounds: (t) => listed(t, { ...RPS, untilMs: stop }), catalog: TWO });
  await s.run(stop + 60 * MIN);
  assert.equal(s.emergencies().length, 1);
  assert.ok(s.emergencies()[0].t <= stop + 80000 + 11 * MIN, `${(s.emergencies()[0].t - stop) / MIN} min after the last start`);
});

test('#6654 the census draws the newer version while the older one runs: the named upgrade goes out at once, once, whatever the rank; unnamed the running grid stays the day\'s (kanban #7678)', async () => {
  const named = [guard.upgradeDaySetting(`rps:${new Date(T1).toISOString().slice(0, 10)}`, NETWORK_ID_TESTNET4)];
  const w = world({ startMs: B, rank: 3, rounds: (t) => listed(t, RPS), catalog: TWO, draws: [NEWER, 19], upgradeDay: named });
  await w.run(B + 30 * MIN);
  assert.deepEqual(w.emergencies().map((p) => [p.t - B, p.gameId, p.upgrade]), [[0, NEWER, true]]);
  const u = world({ startMs: B, rounds: (t) => listed(t, RPS), catalog: TWO, draws: [NEWER, 19] });
  await u.run(B + 40 * MIN);
  assert.deepEqual(u.emergencies(), []);
  // named, and the census draws only the older one yet: nothing; then the newer one: the upgrade
  const draws = [GAME, 18], l = world({ startMs: B, rank: 3, rounds: (t) => listed(t, RPS), catalog: TWO, draws, upgradeDay: named });
  await l.run(B + 5 * MIN); assert.equal(l.emergencies().length, 0);
  draws[0] = NEWER; draws[1] = 19; await l.run(B + 10 * MIN);
  assert.deepEqual(l.emergencies().map((p) => [p.gameId, p.upgrade]), [[NEWER, true]]);
});

test('#6654 a second look few seats answer does not take the place of the first: a dead day is rescued a pass later', async () => {
  const w = world({ startMs: B, rank: 1, seats: 12, rounds: (t, i) => (t >= B + 20 * MIN && t < B + 21 * MIN && i > 0 ? null : empty(t)) });
  await w.run(B + 60 * MIN);
  assert.equal(w.emergencies().length, 1); assert.ok(w.emergencies()[0].t <= B + 21 * MIN, `${(w.emergencies()[0].t - B) / MIN}`);
});

// `seated` as the door says it: from 5 min before the start. Up or Down drawn and never seated is not here: its rescue is up to 154 min late, a card of its own
for (const [name, grid] of [['a round a minute', RPS], ['a round every 1.5 min', NB], ['a round every 15 min', UPDOWN]]) for (const rank of [0, 1])
  test(`#6654 GET /rounds as the seat cuts it, ${name}, rank ${rank}: seated rounds hold the grid back, rounds never seated do not, held by all or by one of twelve`, async () => {
    const good = (s, t) => s - t <= 5 * MIN, none = () => false;
    const first = async (rounds) => { const w = world({ startMs: B + 7000, seats: 12, rank, rounds }); for (; w.t < B + 3 * H && !w.emergencies().length; w.t += MIN) await w.duty.look(); return w.emergencies().length; };
    assert.equal(await first((t) => cut(t, grid, good)), 0);
    if (grid === UPDOWN) return;
    assert.equal(await first((t) => cut(t, grid, none)), 1);
    assert.equal(await first((t, i) => (i === 7 ? cut(t, grid, none) : empty(t))), 1);
  });
