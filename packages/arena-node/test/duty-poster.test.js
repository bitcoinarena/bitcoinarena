// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE POSTS THE ROUNDS ITSELF (kanban #702, 2026-10-26: "The round runners must be an integrated part of the node. Who decides what
// round is posted today? There is something in the spec"): the day's duty engine (src/duty-day.js) and the node's poster (src/duty-poster.js)
// on a fake chain - who is on duty, who posts, the missed day, the node that cannot pay, the newest version, no double posting, the backup
// grid, and every reorg and fork of 2026-10-26 posted again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { dutyDrawOrder, dutyMarkerOutput, backupMarkerOutput, dayStartMs, itemTag, playedOfWindow, dayMarkersOf, postedSeriesOf,
  DUTY_BACKUP_COMMITTEE_LEAD_MS } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { createDayDuty, createGridBase } from '../src/duty-day.js';
import { walletVerdict, dutySetting, planFederations, posterOf, dayTemplate, DUTY_TEMPLATE, RPS_TICKS, esploraSender, templateStands, TEMPLATE_AHEAD_MS } from '../src/duty-poster.js';
import { catalogOf, dayGrid, drawCount, GRID } from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000;
const DAY = 20753;                                   // 2026-10-27: its duty posts the rounds of 10-28
const T0 = dayStartMs(DAY);
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
// the census as entries: each key its own bond (kanban #1325: the duty order is drawn by bond outpoint, bond-weighted)
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const ORDER_Y = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY - 1, entries: ENTRIES });
// kanban #1219: a marker counts only from its creator's own hour - these worlds' markers are the day's duty node's (rank 0, due at once)
const RANK0 = async () => toHex(ORDER[0]);
const GID = 'c4'.repeat(32);
const DEV = 'ab'.repeat(32);
const FED = '33'.repeat(32);

const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
let nonce = 0;
/** A transaction carrying `outputs` (a marker, a series publication): its bytes and its txid as sendrawtransaction names it. */
function txOf(outputs) {
  const raw = fromHex(serializeUnsigned([{ txid: (++nonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null));
  return { raw, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };

/**
 * A FAKE CHAIN AND NODE: blocks every 10 min from 40 h before the day until `nowMs`, transactions placed at given times, a mempool, a
 * wallet. -> the engine's options and what it did (published grids, fee raises).
 */
function world({ nowMs = T0 + 10 * MIN, local = [ORDER[0]], inBlocks = [], mempool = [], wallet = {}, blockHash = {}, seats = ['http://s1'], seatRounds = null,
  canPay = async () => ({ ok: true }), role = 'primary', postedPrimary = async () => false, game = 'nextblock', view = null, dir = null,
  census = async () => ENTRIES, mempoolFails = false, hexes = {}, blockMs = 10 * MIN,
  // WHO A MARKER'S SERIES IS FROM (kanban #1168: only a posting by a node of the day's duty order counts): every series here is held, its
  // creator the census key its first byte names
  creatorOf = async (id) => toHex(KEYS[parseInt(String(id).slice(0, 2), 16) % KEYS.length]) } = {}) {
  const firstHeight = 1000;
  const blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += blockMs, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  for (const { atMs, raw } of inBlocks) { const b = blocks.find((x) => x.t >= atMs); b.transactions.push(raw); }
  const tip = firstHeight + blocks.length - 1;
  const pool = new Map(mempool.map((x) => [x.txid, x.raw]));
  const did = { published: [], bumped: [], gridBase: [], sent: [] };
  const opts = {
    game, item: `${game}-day`, role, postedPrimary, networkId: NETWORK_ID_TESTNET4, local: new Set(local.map(toHex)), dir: dir || mkdtempSync(join(tmpdir(), 'duty-')),
    chain: { view: view || (async () => ({ blocks, firstHeight })), censusEntriesAt: census, seatUrls: async () => seats },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') { if (mempoolFails) throw new Error('bitcoind did not answer getrawmempool'); return [...pool.keys()]; }
      if (m === 'getrawtransaction') { if (!pool.has(p[0])) throw new Error('gone'); return toHex(pool.get(p[0])); }
      if (m === 'getblockhash') return blockHash[p[0]] || `hash-${p[0]}`;
      if (m === 'sendrawtransaction') { const id = toHex(Uint8Array.from(parseTransaction(fromHex(p[0])).txid).reverse()); did.sent.push(id); if (pool.has(id)) throw new Error('txn-already-in-mempool'); pool.set(id, fromHex(p[0])); return id; }
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async (m, p) => {
      if (m === 'gettransaction') { if (!(p[0] in wallet)) throw new Error('not the wallet\'s'); return { confirmations: wallet[p[0]], ...(hexes[p[0]] ? { hex: hexes[p[0]] } : {}) }; }
      if (m === 'bumpfee') { did.bumped.push(p[0]); return { txid: 'b'.repeat(64) }; }
      throw new Error(`no ${m}`);
    },
    gridBase: async (g, slot, o2 = {}) => { did.gridBase.push({ g, slot, ...o2 }); return { ok: true, fields: { gameId: fromHex(GID) }, periodMs: 90000, version: 24, id: GID,
      censusHeight: tip - (o2.depth || 6), censusHash: `hash-${tip - (o2.depth || 6)}`, donationSetId: new Uint8Array(32) }; },
    openGrid: async (kind, o2) => {
      const s = o2.extraOutputs[0].script;
      const m = { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) };
      const txid = (did.published.length + 1).toString(16).padStart(64, 'e');
      did.published.push({ marker: m, committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), slots: o2.slots, kind });
      return { ok: true, txid, series: ['ab'.repeat(32)], lines: ['line'], rounds: o2.slots };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 24, dev: DEV }]]), devOf: { nextblock: DEV },
    // THE SEATS DRAW TODAY'S ROUNDS (the day before this duty's is covered), unless a test says otherwise
    fetchFn: async (url) => ({ ok: true, json: async () => (seatRounds ? seatRounds(url) : { rounds: [0, 1, 2].map((i) => ({ game: { id: GID },
      startTime: new Date(Math.max(T0, nowMs) + 10 * MIN + i * 90000).toISOString(), committee: { drawn: { game: ['k'], settlement: ['k'] } } })) }) }),
    canPay, now: () => nowMs, say: () => {}, creatorOf,
  };
  return { opts, did, tip, blocks, firstHeight };
}
const tagOf = (item) => toHex(itemTag(item));

test('every node computes the same duty order, whatever order it read the census in, and knows its own rank', async () => {
  const shuffled = [ENTRIES[3], ENTRIES[0], ENTRIES[4], ENTRIES[2], ENTRIES[1], ENTRIES[0]];
  assert.deepEqual(dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: shuffled }).map(toHex), ORDER.map(toHex));
  const a = world({ local: [ORDER[0]] }), b = world({ local: [ORDER[1]] });
  const sa = await createDayDuty(a.opts).look(), sb = await createDayDuty(b.opts).look();
  assert.deepEqual(sa.order.map(toHex), sb.order.map(toHex));
  assert.deepEqual(sa.order.map(toHex), ORDER.map(toHex));
  assert.equal(sa.rank, 0); assert.equal(sb.rank, 1);
  // and yesterday's duty, whose grid covers today, for GET /duty
  assert.deepEqual(sa.orders[DAY - 1].order.map(toHex), ORDER_Y.map(toHex));
});

test('only the duty node posts: rank 1 publishes the next day with the day marker, rank 2 posts nothing in the first hour', async () => {
  const a = world({ local: [ORDER[0]] });
  await createDayDuty(a.opts).look();
  assert.equal(a.did.published.length, 1);
  assert.deepEqual(a.did.published[0].marker, { kind: 'D', slot: DAY, tag: tagOf('nextblock-day') });
  assert.equal(a.did.published[0].committeeTimeMs, dayStartMs(DAY + 1) - 12 * H);
  const b = world({ local: [ORDER[1]] });
  await createDayDuty(b.opts).look();
  assert.equal(b.did.published.length, 0);
});

test('a missed day falls to the next node: rank 2 posts it an hour into the day when no marker is seen, rank 3 still waits', async () => {
  const b = world({ local: [ORDER[1]], nowMs: T0 + 70 * MIN });
  await createDayDuty(b.opts).look();
  assert.equal(b.did.published.length, 1);
  assert.equal(b.did.published[0].marker.slot, DAY);
  const c = world({ local: [ORDER[2]], nowMs: T0 + 70 * MIN });
  await createDayDuty(c.opts).look();
  assert.equal(c.did.published.length, 0);
});

test('no double posting: the day marker in the mempool, or in a block, stops the duty node', async () => {
  const marked = txOf([dutyMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(9))]);
  const inPool = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 70 * MIN, mempool: [marked] });
  await createDayDuty(inPool.opts).look();
  assert.equal(inPool.did.published.length, 0);
  const inChain = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 70 * MIN, inBlocks: [{ atMs: T0 + 20 * MIN, raw: marked.raw }] });
  const st = await createDayDuty(inChain.opts).look();
  assert.equal(inChain.did.published.length, 0);
  assert.equal(st.posted, true);
  // and the posting's series are read off it, for who posted it
  assert.deepEqual(st.markers.filter((m) => m.slot === DAY)[0].series, ['09'.repeat(32)]);
});

test('a node that cannot pay skips and says why; the wallet\'s word covers Electrum, no wallet, two wallets and no confirmed coins', async () => {
  const a = world({ local: [ORDER[0]], canPay: async () => ({ ok: false, why: 'the wallet "arena" holds no confirmed coins' }) });
  const st = await createDayDuty(a.opts).look();
  assert.equal(a.did.published.length, 0);
  assert.match(st.wouldPost[0].why, /no confirmed coins/);
  assert.match(walletVerdict({ listed: new Error('getwalletinfo is not served in Electrum mode') }).why, /Electrum/);
  assert.match(walletVerdict({ listed: new Error('Method not found (-32601)') }).why, /without a wallet/);
  assert.match(walletVerdict({ listed: [] }).why, /no wallet loaded/);
  assert.match(walletVerdict({ listed: ['a', 'b'] }).why, /duty_wallet/);
  assert.match(walletVerdict({ listed: ['arena'], unspent: [{ amount: 0.001, confirmations: 0, spendable: true }] }).why, /no confirmed coins/);
  const ok = walletVerdict({ listed: ['arena'], unspent: [{ amount: 0.0012345, confirmations: 3, spendable: true }, { amount: 1, confirmations: 0 }] });
  assert.deepEqual(ok, { canPay: true, wallet: 'arena', confirmedSats: 123450, why: null });
  assert.equal(dutySetting(''), 'auto'); assert.equal(dutySetting('off'), 'off'); assert.equal(dutySetting('1'), 'on');
});

test('the newest version the census can draw is posted (v24 over v13), on the census the seats\' chains hold', async () => {
  const hdr = header(1793000000, 7);
  const censusHash = toHex(Uint8Array.from(blockHashOf(hdr)).reverse());
  const v = (n) => ({ id: String(n).padStart(2, '0').repeat(32), m: { gameName: 'nextblock', version: n, gameDevPubkey: fromHex(DEV), requiredProtocolVersion: 2,
    cores: [{ hash: 'cc'.repeat(32), configs: [] }] } });
  const games = [v(13), v(24)];
  let k = 0;   // each row its own node key: the census minimum counts distinct keys since #2850 (#2915)
  const entry = (hosts) => ({ roles: ['game', 'verify', 'settlement'], hostedGames: hosts.map((g) => fromHex(g.id)), pubkey: new Uint8Array(32).fill(++k) });
  const seats = ['http://s1', 'http://s2', 'http://s3'];
  const gb = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : censusHash),
    censusEntriesAt: async () => [entry(games), entry(games), entry([games[1]])], contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }),
    catalogSeats: async () => seats, chainSeats: async () => seats, localCount: 1, devOf: { nextblock: DEV }, donationSetAt: () => new Uint8Array(32),
    decode: (bytes) => games.find((g) => g.id === toHex(bytes)).m, idOf: (m) => fromHex(games.find((g) => g.m === m).id), manifestSigned: () => true, blockHashOf,
    fetchFn: async (url) => (url.endsWith('/games') ? { ok: true, json: async () => ({ games: games.map((g) => ({ id: g.id, manifest: g.id })) }) }
      : { ok: true, arrayBuffer: async () => hdr.buffer.slice(0) }) });
  const base = await gb.gridBase('nextblock', DAY);
  assert.equal(base.ok, true, base.why);
  assert.equal(base.version, 24);
  assert.equal(base.censusHeight, 2000 - 6);
  // the backup's census, deeper
  assert.equal((await gb.gridBase('nextblock', DAY, { depth: 12 })).censusHeight, 2000 - 12);
  // a census block the seats do not hold is refused
  const off = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : 'ff'.repeat(32)), censusEntriesAt: async () => [], contractAt: () => ({}),
    catalogSeats: async () => seats, chainSeats: async () => seats, localCount: 0, donationSetAt: () => null, blockHashOf, decode: () => null, idOf: () => null,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => hdr.buffer.slice(0) }) });
  const refused = await off.gridBase('nextblock', DAY);
  assert.equal(refused.ok, false);
  assert.match(refused.why, /a branch the seats do not follow/);
});

test('the backup grid: rank 2 posts it from 02:00 even when rank 1 is down, with its own marker, a deeper census and a later committee', async () => {
  const b = world({ local: [ORDER[1]], nowMs: T0 + 2 * H + 10 * MIN, role: 'backup' });
  await createDayDuty(b.opts).look();
  assert.equal(b.did.published.length, 1);
  assert.deepEqual(b.did.published[0].marker, { kind: 'B', slot: DAY, tag: tagOf('nextblock-day') });
  assert.equal(b.did.published[0].committeeTimeMs, dayStartMs(DAY + 1) - DUTY_BACKUP_COMMITTEE_LEAD_MS);
  assert.ok(b.did.published[0].committeeTimeMs > dayStartMs(DAY + 1) - 12 * H);
  assert.equal(b.did.gridBase[0].depth, 12);
  // not before 02:00, never from the day's duty node, never from the node that posted the primary, not twice
  const early = world({ local: [ORDER[1]], nowMs: T0 + 90 * MIN, role: 'backup' });
  await createDayDuty(early.opts).look(); assert.equal(early.did.published.length, 0);
  const first = world({ local: [ORDER[0]], nowMs: T0 + 5 * H, role: 'backup' });
  await createDayDuty(first.opts).look(); assert.equal(first.did.published.length, 0);
  const own = world({ local: [ORDER[1]], nowMs: T0 + 3 * H, role: 'backup', postedPrimary: async () => true });
  await createDayDuty(own.opts).look(); assert.equal(own.did.published.length, 0);
  const seen = txOf([backupMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(4))]);
  const twice = world({ local: [ORDER[2]], nowMs: T0 + 4 * H, role: 'backup', mempool: [seen] });
  await createDayDuty(twice.opts).look(); assert.equal(twice.did.published.length, 0);
  // and the primary engine does not take a backup marker for the day's own
  const primary = world({ local: [ORDER[0]], mempool: [seen] });
  await createDayDuty(primary.opts).look(); assert.equal(primary.did.published.length, 1);
  assert.deepEqual(dayMarkersOf(seen.raw), [{ slot: DAY, tag: tagOf('nextblock-day'), kind: 'B' }]);
});

test('one grid played per window: primary while drawn, backup when the primary is dead, backup never offered beside a drawn primary', () => {
  const ids = (rows) => [...playedOfWindow(rows)].sort();
  // both alive: the primary is played, the backup never offered
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0 }, { id: 'b', backup: true, drawn: true, entries: 0 }]), ['p']);
  // the primary dead (not drawable): the backup is played
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: false, entries: 0 }, { id: 'b', backup: true, drawn: true, entries: 0 }]), ['b', 'p']);
  // no backup: the primary alone
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0 }]), ['p']);
  // a backup that took a stake keeps it, and the primary takes none beside it
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0 }, { id: 'b', backup: true, drawn: true, entries: 2 }]), ['b']);
  // a role not read yet counts as a primary
  assert.deepEqual(ids([{ id: 'p', backup: null, drawn: true, entries: 0 }, { id: 'b', backup: true, drawn: true, entries: 0 }]), ['p']);
});

test('kanban #1119: a primary whose entry opened without its seating certificate leaves the window to its seated backup, at every seat alike', () => {
  const ids = (rows) => [...playedOfWindow(rows)].sort();
  // 2026-11-04 10:30Z: primary b3f22953 drawn but never certified, backup 7ac5dbc0 seated - every seat answered the backup played: false
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0, unseated: true }, { id: 'b', backup: true, drawn: true, entries: 0, unseated: false }]), ['b', 'p']);
  // before its entry opens an uncertified primary still holds the window (its seating may close yet)
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0, unseated: false }, { id: 'b', backup: true, drawn: true, entries: 0, unseated: false }]), ['p']);
  // once the backup took an entry it keeps the window, even if the primary is certified late
  assert.deepEqual(ids([{ id: 'p', backup: false, drawn: true, entries: 0, unseated: false }, { id: 'b', backup: true, drawn: true, entries: 1, unseated: false }]), ['b']);
});

// THE REORGS AND FORKS OF 2026-10-26 (the owner: "The hardened round poster must also check for reorgs and forks and repost automatically as
// needed. We may never be without a valid round on a day")
const keptPosting = (dir, k) => writeFileSync(join(dir, `nextblock-day-${k.slot}.json`), JSON.stringify({ item: 'nextblock-day', target: new Date(dayStartMs(k.slot + 1)).toISOString(),
  series: ['ab'.repeat(32)], lines: ['line'], posted: [{ took: 1, of: 1 }], emergency: false, gameId: GID, version: 24, ...k }) + '\n');

test('(a) a posting whose census block the chain left (our nodes on their own branch from 157625) is dead and the day is posted again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const pub = txOf([dutyMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(5))]);
  const w = world({ local: [ORDER[0]], nowMs: T0 + 3 * H, dir, inBlocks: [{ atMs: T0 + 20 * MIN, raw: pub.raw }], blockHash: { 1100: 'the-branch-the-chain-follows' } });
  keptPosting(dir, { slot: DAY, txid: pub.txid, censusHeight: 1100, censusHash: 'the-branch-we-left', committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1) });
  await createDayDuty(w.opts).look();
  assert.equal(w.did.published.length, 1);
  assert.deepEqual(w.did.published[0].marker, { kind: 'D', slot: DAY, tag: tagOf('nextblock-day-emergency') });
  // covering the whole next day, from its start
  assert.equal(w.did.published[0].firstCloseMs - 45000, dayStartMs(DAY + 1));
});

test('(b) a reorg drops the publication back to the mempool: watched, its fee raised near its committee, reposted once its beacon passed it', async () => {
  // today's grid (posted yesterday): its committee (00:00 less 12 h) is long past, the beacon came, the publication is in the mempool again
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const pub = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(6))]);
  const w = world({ local: [ORDER[0]], nowMs: T0 + 30 * MIN, dir, mempool: [pub], inBlocks: [], seatRounds: () => ({ rounds: [] }) });
  keptPosting(dir, { slot: DAY - 1, txid: pub.txid, committeeMs: T0 - 12 * H, firstStartMs: T0, postedAtMs: T0 - 10 * H });
  await createDayDuty(w.opts).look();
  const em = w.did.published.find((p) => p.marker.slot === DAY - 1);
  assert.ok(em, 'an emergency grid for the rest of today');
  assert.equal(em.marker.tag, tagOf('nextblock-day-emergency'));
  // tomorrow's, unconfirmed with its committee less than 3 h ahead of the chain's median: its fee is raised, once
  const dir2 = mkdtempSync(join(tmpdir(), 'duty-'));
  const pub2 = txOf([dutyMarkerOutput(DAY, 'nextblock-day')]);
  const w2 = world({ local: [ORDER[0]], nowMs: T0 + 10 * H, dir: dir2, mempool: [pub2], wallet: { [pub2.txid]: 0 } });
  keptPosting(dir2, { slot: DAY, txid: pub2.txid, committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1) });
  const d2 = createDayDuty(w2.opts);
  await d2.look(); await d2.look();
  assert.deepEqual(w2.did.bumped, [pub2.txid]);
});

test('(c) a publication conflicted by a fee raise elsewhere (d2a9c0c7 / 094e6875) is dead at once and the day is posted again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const w = world({ local: [ORDER[0]], nowMs: T0 + 40 * MIN, dir, wallet: { ['c1'.repeat(32)]: -1 } });
  keptPosting(dir, { slot: DAY, txid: 'c1'.repeat(32), committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1) });
  await createDayDuty(w.opts).look();
  assert.equal(w.did.published.length, 1);
  assert.equal(w.did.published[0].marker.slot, DAY);
});

test('(d) a day not drawable on the seats for the newest version gets an emergency grid for the rest of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const pub = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(7))]);
  const undrawn = () => ({ rounds: [0, 1, 2].map((i) => ({ game: { id: GID }, startTime: new Date(T0 + 3 * H + i * 90000).toISOString(), committee: { drawn: false, why: 'no committee: 0 game nodes' } })) });
  const w = world({ local: [ORDER[0]], nowMs: T0 + 30 * MIN, dir, inBlocks: [{ atMs: T0 - 20 * H, raw: pub.raw }], seats: ['http://s1', 'http://s2', 'http://s3'], seatRounds: undrawn });
  keptPosting(dir, { slot: DAY - 1, txid: pub.txid, committeeMs: T0 - 12 * H, firstStartMs: T0, postedAtMs: T0 - 8 * H });
  const st = await createDayDuty(w.opts).look();
  const em = w.did.published.find((p) => p.marker.slot === DAY - 1);
  assert.ok(em, JSON.stringify(st.days));
  assert.equal(em.marker.tag, tagOf('nextblock-day-emergency'));
});

// KANBAN #3380 (2026-11-22): three Next Block emergency grids naming config 00..00 - refused by every seat - filled the cap of three, and the
// grid the seats would take was never posted. A posting whose series every seat refuses (seriesRefused) is not under the cap
test('#3380 emergency grids every seat refuses do not fill the cap: the fourth, valid one is posted', async () => {
  const run = async (seriesRefused) => {
    const dir = mkdtempSync(join(tmpdir(), 'duty-'));
    const pub = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(7))]);
    const bad = [0x81, 0x82, 0x83].map((b) => txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day-emergency'), seriesPublicationOutput(new Uint8Array(32).fill(b))]));
    const undrawn = () => ({ rounds: [0, 1, 2].map((i) => ({ game: { id: GID }, startTime: new Date(T0 + 3 * H + i * 90000).toISOString(), committee: { drawn: false, why: 'no committee: 0 game nodes' } })) });
    const w = world({ local: [ORDER[0]], nowMs: T0 + 30 * MIN, dir, inBlocks: [{ atMs: T0 - 20 * H, raw: pub.raw }, ...bad.map((b) => ({ atMs: T0 - 19 * H, raw: b.raw }))],
      seats: ['http://s1', 'http://s2', 'http://s3'], seatRounds: undrawn });
    keptPosting(dir, { slot: DAY - 1, txid: pub.txid, committeeMs: T0 - 12 * H, firstStartMs: T0, postedAtMs: T0 - 8 * H });
    await createDayDuty({ ...w.opts, seriesRefused }).look();
    return w.did.published.find((p) => p.marker.slot === DAY - 1 && p.marker.tag === tagOf('nextblock-day-emergency'));
  };
  assert.equal(await run(null), undefined, 'three emergency grids counted: the cap holds the fourth back');
  const refused = async (ids) => (ids.some((id) => /^8[123]/.test(id)) ? 'its core runs config 2170f250, not 0000000000000000' : null);
  assert.ok(await run(refused), 'the three refused ones do not count: the valid grid is posted');
});

// KANBAN #3380 (2026-11-23 02:20-02:28Z): seat 6's Next Block engine re-posted the lines of its refused postings (config 00..00) on every pass -
// each seat that did not answer asked 30 times - and the valid emergency grid, confirmed at 162867, waited behind them; no line reached a seat
test('#3380 a refused posting is kept dead and its line is not posted again; a confirmed grid not yet posted goes first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const bad = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day-emergency'), seriesPublicationOutput(new Uint8Array(32).fill(0x81))]);
  const good = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day-emergency'), seriesPublicationOutput(new Uint8Array(32).fill(0x92))]);
  const w = world({ local: [ORDER[0]], nowMs: T0 + 30 * MIN, dir, inBlocks: [{ atMs: T0 - 19 * H, raw: bad.raw }, { atMs: T0 - 2 * H, raw: good.raw }] });
  const file = (n) => join(dir, `nextblock-day-${DAY - 1}-e${n}.json`);
  const base = { item: 'nextblock-day', slot: DAY - 1, target: new Date(T0).toISOString(), emergency: true, gameId: GID, version: 24, committeeMs: T0 - 12 * H, firstStartMs: T0 };
  writeFileSync(file(1), JSON.stringify({ ...base, txid: bad.txid, series: ['81'.repeat(32)], lines: ['bad-line'], posted: [{ took: 3, of: 30 }], postedAtMs: 0 }) + '\n');
  writeFileSync(file(2), JSON.stringify({ ...base, txid: good.txid, series: ['92'.repeat(32)], lines: ['good-line'], posted: null }) + '\n');
  const sent = [];
  const seriesRefused = async (ids) => (ids.some((id) => id.startsWith('81')) ? 'its core runs config 2170f250, not 0000000000000000' : null);
  const d = createDayDuty({ ...w.opts, seriesRefused, postSeries: async (line) => { sent.push(line); return { took: 30, of: 30, refused: [] }; } });
  await d.look();
  await d.look();
  assert.equal(JSON.parse(readFileSync(file(1), 'utf8')).verdict.state, 'dead', 'the refused posting is written dead');
  assert.deepEqual(sent.filter((l) => l === 'bad-line'), [], 'the refused line is not posted again');
  assert.equal(sent[0], 'good-line', 'the confirmed grid not yet posted goes first');
});

// SEAT 4, 2026-10-26 11:38-11:43Z (ARENA_DUTY_POST=on, dry): old rounds' views timed out every few seconds, every census read was held "a
// block read failed less than a minute ago", the day's anchor census never read - GET /duty "anchor: null, order: []" - and its first pass
// saw no seat and planned emergency grids for days that were posted and drawn
test('seat 4: a census at the anchor that does not read gives no order, says why, and posts nothing - the next pass that reads it does', async () => {
  let reads = 0;
  const w = world({ local: [ORDER[0]], census: async () => { reads++; if (reads <= 2) throw new Error('a block read failed less than a minute ago: read again after it'); return ENTRIES; } });
  const d = createDayDuty(w.opts);
  const st = await d.look();
  assert.equal(w.did.published.length, 0);
  assert.equal(st.order.length, 0);
  assert.equal(st.ready.ok, false);
  assert.match(st.ready.why, /no census at the day's anchor \d+ yet: a block read failed/);
  assert.ok(Number.isInteger(st.orders[DAY].anchor), 'the anchor is said even while its census is not read');
  await d.look();
  assert.equal(w.did.published.length, 1);
  assert.equal(w.did.published[0].marker.slot, DAY);
});

test('seat 4: no emergency grid on the word of seats that did not answer, nor before the mempool was read; an empty answer is not kept', async () => {
  // today's grid posted by another node, its rounds drawn - but no seat answers yet: no emergency grid, and the next pass asks again
  const pub = txOf([dutyMarkerOutput(DAY - 1, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(8))]);
  let answering = false, asked = 0;
  const w = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 30 * MIN, inBlocks: [{ atMs: T0 - 20 * H, raw: pub.raw }], seats: ['http://s1', 'http://s2', 'http://s3'],
    seatRounds: () => { asked++; if (!answering) throw new Error('fetch failed'); return { rounds: [0, 1, 2].map((i) => ({ game: { id: GID }, startTime: new Date(T0 + H + i * 90000).toISOString(),
      committee: { drawn: { game: ['k'], settlement: ['k'] } } })) }; } });
  // tomorrow's posted too, so the only thing a pass could post is an emergency grid
  w.opts.chain.view = (await (async () => { const v = await w.opts.chain.view(); v.blocks[v.blocks.length - 3].transactions.push(txOf([dutyMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(10))]).raw); return async () => v; })());
  const d = createDayDuty(w.opts);
  const st = await d.look();
  assert.equal(w.did.published.length, 0, JSON.stringify(st.days));
  assert.match(st.ready.why, /0 of 3 seats answered/);
  answering = true;
  const before = asked;
  const st2 = await d.look();
  assert.ok(asked > before, 'the empty answer was not kept');
  assert.equal(w.did.published.length, 0);
  assert.equal(st2.ready.ok, true);
  assert.equal(st2.days[new Date(T0).toISOString().slice(0, 10)].state, 'drawable');
  // a pass that cannot read the mempool posts no day
  const m = world({ creatorOf: RANK0, local: [ORDER[0]], mempoolFails: true });
  const sm = await createDayDuty(m.opts).look();
  assert.equal(m.did.published.length, 0);
  assert.match(sm.wouldPost[0].why, /mempool could not be read/);
});

test('an anchor at the bottom of a short chain view is not taken: the view is widened and the day waits', async () => {
  const w = world({ local: [ORDER[0]] });
  const all = await w.opts.chain.view();
  const cut = all.blocks.findIndex((b) => b.t >= T0 - 20 * H);          // the view starts 20 h before the day: yesterday's anchor is older
  let widened = 0;
  w.opts.chain.view = async () => ({ blocks: all.blocks.slice(cut), firstHeight: all.firstHeight + cut });
  w.opts.chain.widen = () => { widened++; };
  const st = await createDayDuty(w.opts).look();
  assert.equal(widened, 1);
  assert.equal(st.orders[DAY - 1].anchor, null);
  assert.match(st.orders[DAY - 1].why, /older than the \d+ blocks/);
  // today's own anchor (03:00 less) is in the view: its order stands and the day is posted
  assert.deepEqual(st.order.map(toHex), ORDER.map(toHex));
  assert.equal(w.did.published.length, 1);
});

test('a seat or a chain read that fails never stops the poster: the pass says why and the next one tries again', async () => {
  const w = world({ view: async () => { throw new Error('fetch failed: connect ETIMEDOUT 198.51.100.106:6281'); } });
  const d = createDayDuty(w.opts);
  const st = await d.look();
  assert.match(st.error.why, /ETIMEDOUT/);
  await d.look();
});

test('who posted a day: the creator key of the series its marked transaction publishes, its rank, and whether a fallback posted it', () => {
  const t = { creatorPubkey: ORDER[1] };
  const p = posterOf({ series: ['aa'], templateOf: (id) => (id === 'aa' ? t : null), order: ORDER });
  assert.deepEqual(p, { poster: toHex(ORDER[1]), posterRank: 2, fallback: true });
  assert.deepEqual(posterOf({ series: ['zz'], templateOf: () => null, order: ORDER }), { poster: null, posterRank: null, fallback: false });
  const pub = txOf([dutyMarkerOutput(DAY, 'x'), seriesPublicationOutput(new Uint8Array(32).fill(3))]);
  assert.deepEqual(postedSeriesOf(pub.raw), ['03'.repeat(32)]);
});

test('the federations a node posts in are the OPEN ones its records list, a draining one replaced by its OPEN successor', () => {
  const A = 'aa'.repeat(32), B = 'bb'.repeat(32), C = 'cc'.repeat(32);
  assert.deepEqual(planFederations([{ federation: A, status: 'OPEN' }, { federation: B, status: 'DRAINING', successor: C }, { federation: C, status: 'OPEN' }]), [A, C]);
  assert.deepEqual(planFederations([{ federation: A, status: 'CLOSED' }]), []);
  // SEAT 4, 2026-10-26: four OPEN records, two of them throwaway test federations no day was posted in - the days go where the last days went
  const T2 = '99'.repeat(32), E = 'e2'.repeat(32);
  const live = [{ federation: A, status: 'OPEN' }, { federation: B, status: 'OPEN' }, { federation: T2, status: 'OPEN' }, { federation: E, status: 'OPEN' }];
  assert.deepEqual(planFederations(live, { played: [A, B] }), [A, B]);
  assert.deepEqual(planFederations(live, { named: [A], played: [A, B] }), [A]);
  assert.deepEqual(planFederations([{ federation: A, status: 'DRAINING', successor: C }, { federation: C, status: 'OPEN' }], { played: [A] }), [C]);
});

test('the day\'s template is the last one this node holds of the app, else the built-in shape', () => {
  const held = [{ seriesGrid: true, networkId: NETWORK_ID_TESTNET4, gameId: fromHex(GID), startTimeMs: 5n, stakeMsat: 100000n, protocolVersion: 16, creatorPubkey: ORDER[0], censusRoot: new Uint8Array(32) }];
  const t = dayTemplate({ held, family: new Set([GID]), networkId: NETWORK_ID_TESTNET4, game: 'rps' });
  assert.equal(t.from, 'held'); assert.equal(t.contract.protocolVersion, 16); assert.equal(t.contract.creatorPubkey, undefined); assert.equal(t.contract.censusRoot, undefined);
  const b = dayTemplate({ held: [], family: new Set(), networkId: NETWORK_ID_TESTNET4, game: 'rps', ownRelay: 'https://n.example' });
  // kanban #2864 (2.0 port ab5b4df18): an RPS round ended 10 s after its close - 301 ticks; 20 s since #6105 - 901
  assert.equal(b.from, 'built-in'); assert.equal(b.contract.blockTicks, 901); assert.deepEqual(b.contract.publicationRelays, ['https://n.example']);
  assert.equal(DUTY_TEMPLATE.stakeMsat, 100000n);
  void catalogOf;
});

// kanban #6183: the day's shape is read only from a grid that starts soon, names a window a round may have, and - as the poster asks it - was
// created by a census node, this node or a named creator
test('#6183 the day\'s template is taken only from a grid of a known creator that starts soon and names an allowed window', () => {
  const nowMs = T0 + H, creators = new Set([toHex(ORDER[0])]);
  const own = { seriesGrid: true, networkId: NETWORK_ID_TESTNET4, gameId: fromHex(GID), startTimeMs: BigInt(nowMs + 24 * H), objectionWindowMs: 600000n, stakeMsat: 100000n,
    publicationRelays: ['https://ours'], creatorPubkey: ORDER[0] };
  const other = { ...own, startTimeMs: own.startTimeMs + 1000n, publicationRelays: ['https://theirs'] };   // later than ours: the newest held
  const shape = (held, over = {}) => dayTemplate({ held, family: new Set([GID]), networkId: NETWORK_ID_TESTNET4, game: 'nextblock', relays: [], creators, trusted: creators, nowMs, ...over }).contract.publicationRelays;
  assert.deepEqual(shape([own]), ['https://ours'], 'the honest day is carried on');
  assert.deepEqual(shape([own, { ...other, creatorPubkey: undefined }]), ['https://ours'], 'a series naming no creator');
  assert.deepEqual(shape([own, { ...other, creatorPubkey: new Uint8Array(32).fill(0x77) }]), ['https://ours'], 'a creator outside census and named creators');
  assert.deepEqual(shape([own, { ...other, startTimeMs: BigInt(nowMs + TEMPLATE_AHEAD_MS + 1) }]), ['https://ours'], 'a start far ahead, even by a census node');
  assert.deepEqual(shape([own, { ...other, objectionWindowMs: 1n }]), ['https://ours'], 'a window no round may have');
  assert.deepEqual(shape([own, other]), ['https://theirs'], 'a newer day of this node or a named creator is carried, as before');
  // kanban #8455, the ruling on #6183: a census node that is neither may be the template, its relays never
  const census = { ...other, creatorPubkey: ORDER[1] }, both = new Set([...creators, toHex(ORDER[1])]);
  assert.deepEqual(shape([own, census], { creators: both, ownRelay: 'https://n.example' }), ['https://n.example'], 'a foreign grid\'s relays are not carried');
  assert.equal(dayTemplate({ held: [{ ...other, creatorPubkey: undefined }], family: new Set([GID]), networkId: NETWORK_ID_TESTNET4, game: 'nextblock', relays: [], creators, nowMs }).from, 'built-in');
  assert.equal(templateStands({ ...own, objectionWindowMs: 60000n }, { creators, nowMs }), true, 'a head-to-head day keeps standing');
  // the poster asks with its creators, for the shape and for the federations it names
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  assert.match(src, /dayTemplate\(\{ held: seat\.heldTemplates\(\), creators: await shapeCreators\(\)/);
  assert.match(src, /templateStands\(t, \{ creators, nowMs \}\)/);
});

test('the node\'s poster: off says so on GET /duty and runs nothing; auto on an Electrum chain says why it cannot pay', async () => {
  const { createDutyPoster } = await import('../src/duty-poster.js');
  const base = { walletCall: () => async () => { throw new Error('no wallet'); }, networkIdHex: () => toHex(NETWORK_ID_TESTNET4),
    censusEntriesAt: async () => [], dutyCensus: async () => ({ ok: false, why: 'none' }), chainBlocks: async () => ({ blocks: [] }),
    dir: mkdtempSync(join(tmpdir(), 'duty-')), nodeSecret: new Uint8Array(32).fill(7), log: () => {}, fetchFn: async () => ({ ok: false, status: 404 }) };
  const seat = { port: 1, host: '127.0.0.1', endpoint: null, heldTemplates: () => [], nameFunded: () => {}, donationSetAt: () => new Uint8Array(32), nodeKey: KEYS[0] };
  const off = createDutyPoster({ ...base, call: async () => { throw new Error('not asked'); }, env: { ARENA_DUTY_POST: 'off' } });
  off.attach(seat);
  await off.pass();
  const s1 = off.status();
  assert.equal(s1.setting, 'off'); assert.equal(s1.on, false); assert.equal(s1.days.length, 2);
  assert.deepEqual(s1.days.map((d) => d.period), ['today', 'next']);
  off.stop();
  const electrum = createDutyPoster({ ...base, call: async (m) => { if (m === 'listwallets') throw new Error('listwallets is not served in Electrum mode'); throw new Error('no'); }, env: {} });
  electrum.attach(seat);
  await electrum.pass();
  const s2 = electrum.status();
  assert.equal(s2.setting, 'auto'); assert.equal(s2.on, false); assert.equal(s2.wallet.canPay, false);
  assert.match(s2.wallet.why, /Electrum/);
  assert.equal(s2.node, toHex(KEYS[0]));
  electrum.stop();
});

// kanban #791: the chain index is made once per chain view and shared by every day duty; a view grown in place is indexed anew
test('one chain view, two day duties: both see the posted marker; a block appended to the same view in place is indexed again', async () => {
  const marked = txOf([dutyMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(9))]);
  const base = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 70 * MIN });
  const shared = { blocks: base.blocks, firstHeight: base.firstHeight };       // one object, as the duty poster's chainView hands out
  const a = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 70 * MIN, view: async () => shared });
  const st0 = await createDayDuty(a.opts).look();
  assert.equal(a.did.published.length, 1, 'no marker yet: the duty node posts');
  assert.equal(st0.markers.filter((m) => m.slot === DAY && m.txid === marked.txid).length, 0);
  // the marker arrives in a new block, appended to the same view object
  shared.blocks.push({ header: header(Math.floor((T0 + 71 * MIN) / 1000), shared.blocks.length), transactions: [marked.raw], t: T0 + 71 * MIN });
  const b = world({ creatorOf: RANK0, local: [ORDER[0]], nowMs: T0 + 72 * MIN, view: async () => shared });
  const c = world({ creatorOf: RANK0, local: [ORDER[1]], nowMs: T0 + 72 * MIN, view: async () => shared });
  const sb = await createDayDuty(b.opts).look(), sc = await createDayDuty(c.opts).look();
  for (const [s, who] of [[sb, 'rank 0'], [sc, 'rank 1']]) {
    assert.equal(s.posted, true, `${who} sees the day posted`);
    assert.deepEqual(s.markers.filter((m) => m.slot === DAY && m.txid === marked.txid)[0].series, ['09'.repeat(32)], `${who} reads its series`);
  }
  assert.equal(b.did.published.length + c.did.published.length, 0, 'and neither posts again');
});

test('dayTemplate: named relays replace a held template\'s and the built-in one (kanban #808)', () => {
  const r = dayTemplate({ held: [], family: new Set(), networkId: new Uint8Array(32), game: 'rps', ownRelay: 'http://own', relays: ['https://a/1', 'https://a/2'] });
  assert.deepEqual([r.from, r.contract.publicationRelays], ['built-in', ['https://a/1', 'https://a/2']]);
  assert.deepEqual(dayTemplate({ held: [], family: new Set(), networkId: new Uint8Array(32), game: 'rps', ownRelay: 'http://own', relays: [] }).contract.publicationRelays, ['http://own']);
});


// ---------------------------------------------------------------- kanban #1126: a fee raise re-announced, a dropped publication sent again
/** A transaction spending `parent` (display txid) with `outputs`: its hex and txid. */
function spendOf(parent, outputs = [{ value: 1000, script: Uint8Array.from([0x51]) }]) {
  const hex = serializeUnsigned([{ txid: parent, vout: 0 }], outputs.map(outBytes), null);
  return { hex, raw: fromHex(hex), txid: toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()) };
}

test('kanban #1126: a fee raise is announced again with its new txid, to the seats the first announcement reached, until every seat took it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const pub = txOf([dutyMarkerOutput(DAY, 'nextblock-day')]);
  const bumped = spendOf('77'.repeat(32), [dutyMarkerOutput(DAY, 'nextblock-day')]);
  let nowMs = T0 + 10 * H;
  const w = world({ local: [ORDER[0]], nowMs, dir, mempool: [pub], wallet: { [pub.txid]: 0, [bumped.txid]: 0 }, hexes: { [bumped.txid]: bumped.hex } });
  w.opts.walletRpc = ((inner) => async (m, p) => (m === 'bumpfee' ? (w.did.bumped.push(p[0]), { txid: bumped.txid }) : inner(m, p)))(w.opts.walletRpc);
  w.opts.now = () => nowMs;
  const said = []; w.opts.say = (o) => said.push(o);
  const announced = []; let takes = [3, 4];
  w.opts.announce = async (a) => { announced.push(a); return { took: takes.shift(), of: 4 }; };
  keptPosting(dir, { slot: DAY, txid: pub.txid, committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1), announcedTxid: pub.txid, announcedTo: ['http://s1', 'http://s2'] });
  const d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.bumped, [pub.txid]);
  assert.equal(announced.length, 1, 'the new txid announced in the pass that raised the fee');
  assert.deepEqual([announced[0].tx, announced[0].lines, announced[0].targets], [bumped.hex, ['line'], ['http://s1', 'http://s2']]);
  const line = said.find((o) => o.dutyDay === 're-announced');
  assert.deepEqual([line.txid, line.replaced, line.seats], [bumped.txid.slice(0, 16), [pub.txid.slice(0, 16)], '3/4']);
  // one seat did not take it: not asked again within 10 min, asked again after - then all took it and it is not asked again
  nowMs += 5 * MIN; await d.look(); assert.equal(announced.length, 1);
  nowMs += 6 * MIN; await d.look(); assert.equal(announced.length, 2);
  nowMs += 11 * MIN; await d.look(); assert.equal(announced.length, 2);
  const kept = JSON.parse(readFileSync(join(dir, `nextblock-day-${DAY}.json`), 'utf8'));
  assert.deepEqual([kept.txid, kept.announcedTxid, kept.replaced, kept.announce.took], [bumped.txid, bumped.txid, [pub.txid], 4]);
});

test('kanban #1126: a publication in no block and no mempool is sent again, parents first, to our bitcoind and to the public chain, once per 10 min', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  const parent = spendOf('66'.repeat(32));                               // the unconfirmed funding it spends
  const pub = spendOf(parent.txid, [dutyMarkerOutput(DAY, 'nextblock-day')]);
  let nowMs = T0 + 2 * H;
  const w = world({ local: [ORDER[0]], nowMs, dir, mempool: [], wallet: { [pub.txid]: 0, [parent.txid]: 0, ['66'.repeat(32)]: 3 },
    hexes: { [pub.txid]: pub.hex, [parent.txid]: parent.hex, ['66'.repeat(32)]: '00' } });
  w.opts.now = () => nowMs;
  const said = []; w.opts.say = (o) => said.push(o);
  const pub2 = [];
  w.opts.publicSend = async (hex) => { pub2.push(hex); return hex === parent.hex ? { ok: false, status: 400, text: 'sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}', base: 'https://mempool.space/testnet4/api' }
    : { ok: true, status: 200, text: pub.txid, base: 'https://mempool.space/testnet4/api' }; };
  keptPosting(dir, { slot: DAY, txid: pub.txid, committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1) });
  const d = createDayDuty(w.opts);
  await d.look(); await d.settled();
  assert.deepEqual(w.did.sent, [parent.txid, pub.txid], 'parents first, the confirmed grandparent not sent');
  assert.deepEqual(pub2, [parent.hex, pub.hex]);
  const local = said.find((o) => o.dutyDay === 'rebroadcast'), web = said.find((o) => o.dutyDay === 'sent to the public chain');
  assert.deepEqual(local.answers.map((a) => a.ok), [true, true]);
  assert.deepEqual(web.answers.map((a) => [a.ok, a.status]), [[false, 400], [true, 200]]);
  assert.match(web.answers[0].answer, /already in block chain/);
  // in the mempool now: within 10 min nothing is sent; after it, only the public chain is asked (our bitcoind holds it)
  nowMs += 5 * MIN; await d.look(); await d.settled();
  assert.equal(w.did.sent.length, 2); assert.equal(pub2.length, 2);
  nowMs += 6 * MIN; await d.look(); await d.settled();
  assert.equal(w.did.sent.length, 2); assert.equal(pub2.length, 4);
  // a dead posting (conflicted) is never sent
  const dir2 = mkdtempSync(join(tmpdir(), 'duty-'));
  const w2 = world({ local: [ORDER[0]], nowMs: T0 + 2 * H, dir: dir2, wallet: { [pub.txid]: -1 }, hexes: { [pub.txid]: pub.hex } });
  const sent2 = []; w2.opts.publicSend = async (h) => { sent2.push(h); return { ok: true, status: 200, text: '' }; };
  keptPosting(dir2, { slot: DAY, txid: pub.txid, committeeMs: dayStartMs(DAY + 1) - 12 * H, firstStartMs: dayStartMs(DAY + 1) });
  const d2 = createDayDuty(w2.opts); await d2.look(); await d2.settled();
  assert.deepEqual([w2.did.sent.filter((x) => x === pub.txid), sent2], [[], []]);
});

test('kanban #1126, #3971: the Esplora sender sends to every base (spec §25A.6 "broadcast goes to all"); a base that does not answer does not stop the others', async () => {
  const asked = [];
  let t = 0;
  const send = esploraSender({ bases: ['https://a/api', 'https://b/api'], now: () => t, fetchFn: async (url, o) => {
    asked.push(url);
    if (url.startsWith('https://a')) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    assert.equal(o.method, 'POST'); return { ok: true, status: 200, text: async () => 'ab'.repeat(32) };
  } });
  const r = await send('0200');
  assert.deepEqual([r.ok, r.status, r.base], [true, 200, 'https://b/api']);
  await send('0200');
  assert.deepEqual(asked, ['https://a/api/tx', 'https://b/api/tx', 'https://a/api/tx', 'https://b/api/tx'], 'every base is sent every transaction');
});

// kanban #3970 (§25A.4): a day posted from a manifest's duty template writes exactly its shape - its round, its entry, how many a day - and
// each stake of it as its own series in every federation; a family that is no legacy app has its own day duty and marker item
test('kanban #3970: a template day posts every stake as its own table, the shape\'s period and count, and a template family runs its own duty', async () => {
  const tpl = { periodMs: 90000, entryAfterStartMs: 45000, perDay: 960, kind: 1, stakesSat: [0n, 100n] };
  const a = world({ local: [ORDER[0]] });
  const seen = [];
  a.opts.openGrid = async (kind, o2) => { seen.push({ kind, o2 }); return { ok: true, txid: 'e'.repeat(64), series: ['ab'.repeat(32), 'cd'.repeat(32)], lines: ['l1', 'l2'], rounds: o2.slots * 2 }; };
  a.opts.gridBase = async (g, slot, o2 = {}) => ({ ok: true, fields: { gameId: fromHex(GID) }, version: 8, id: GID, censusHeight: a.tip - 6, censusHash: `hash-${a.tip - 6}`,
    donationSetId: new Uint8Array(32), requiredProtocol: 40, template: tpl });
  await createDayDuty(a.opts).look();
  assert.equal(seen.length, 1);
  const { kind, o2 } = seen[0];
  assert.deepEqual(kind.tableFields.map((t) => [toHex(t.federationId), t.stakeMsat]), [[FED, 0n], [FED, 100000n]]);
  assert.equal(kind.stakeMsat, undefined, 'no stake over the tables\' own');
  assert.deepEqual([o2.slots, Number(o2.windowMs), Number(o2.entryAfterStartMs)], [960, 90000, 45000]);
  // a family no legacy app is: its own item, no throw
  const b = world({ local: [ORDER[0]], game: 't-stacker-cdcdcdcdcdcdcdcd' });
  b.opts.template = true; b.opts.item = 't-stacker-cdcdcdcdcdcdcdcd-day'; b.opts.name = 'nextblock';   // the world's catalog: its rounds are the family's
  b.opts.gridBase = a.opts.gridBase;
  const got = [];
  b.opts.openGrid = async (kind2, o3) => { got.push(o3); const s = o3.extraOutputs[0].script; return { ok: true, txid: 'f'.repeat(64), series: ['ab'.repeat(32)], lines: ['l'], rounds: o3.slots, tag: toHex(s.subarray(10, 14)) }; };
  await createDayDuty(b.opts).look();
  assert.equal(got.length, 1);
  assert.equal(toHex(got[0].extraOutputs[0].script.subarray(10, 14)), tagOf('t-stacker-cdcdcdcdcdcdcdcd-day'));
  assert.throws(() => createDayDuty({ ...b.opts, template: false }), /no day duty/);
});

// KANBAN #7678 (live 2026-12-25 23:58:47Z): the 12-26 day had a confirmed grid of version 16, drawn on 5 of 5 seats; 17 got listed during the day, the
// duty asked the seats only about 17, read "drawn on 0 of 0 seats" as "no seat lists its first rounds" and posted an emergency grid of 17 beside it.
// The grid base is the real one (createGridBase) over a census that lists `listed`.
const V15 = '15'.repeat(32), V16 = '16'.repeat(32), V17 = '17'.repeat(32), S16 = 0x61, S17 = 0x62;
const NEXT = dayStartMs(DAY + 1), FIVE = [1, 2, 3, 4, 5].map((n) => `http://s${n}`);
const markerTx = (item, seriesByte, output = dutyMarkerOutput) => txOf([output(DAY, item), seriesPublicationOutput(new Uint8Array(32).fill(seriesByte))]);
const drawnRow = (id, ms) => ({ game: { id }, startTime: new Date(ms).toISOString(), committee: { drawn: { game: ['k'], settlement: ['k'] } } });
const unreadRow = (id, ms) => ({ game: { id }, startTime: new Date(ms).toISOString(), committee: { drawn: false, why: 'this node has no chain view for that round, so it cannot say who is bonded' } });
const comingRows = (id, nowMs, rowOf = drawnRow) => [1, 2, 3].map((i) => Math.max(NEXT, nowMs) + i * 90000).filter((ms) => ms < NEXT + 24 * H && ms - nowMs <= 3 * H).map((ms) => rowOf(id, ms));
function versionWorld({ nowMs, grids = [[markerTx('nextblock-day', S16), T0 + 20 * MIN]], rounds = () => [], listed = [V16, V17], held = { [S16]: V16, [S17]: V17 }, dir = null, pin = null, builtin = undefined, local = KEYS, blockMs = 10 * MIN }) {
  // today's own rounds are drawn, so tomorrow (DAY) is the only day a pass could post for
  const today = nowMs < NEXT ? [drawnRow(V17, nowMs + 60000)] : [];
  // every key is this node's unless a test says otherwise: rank 0 on both days, so no rank's wait hides a grid that is due
  const w = world({ nowMs, dir, local, blockMs, seats: FIVE, inBlocks: grids.map(([tx, atMs]) => ({ raw: tx.raw, atMs })),
    seatRounds: (url) => { const own = rounds(FIVE.findIndex((s) => url.startsWith(s))); if (own === null) throw new Error('fetch failed'); return { rounds: [...today, ...own] }; } });
  const manifests = [[V15, 15], [V16, 16], [V17, 17]].map(([id, version]) => ({ id, m: { gameName: 'nextblock', version, gameDevPubkey: fromHex(DEV), requiredProtocolVersion: 2, cores: [{ hash: 'cc'.repeat(32), configs: [] }] } }));
  const said = [], hdr = header(1793000000, 7), hash = toHex(Uint8Array.from(blockHashOf(hdr)).reverse());
  const gb = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? w.tip : hash), contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }),
    censusEntriesAt: async () => listed && [1, 2, 3].map((n) => ({ roles: ['game', 'verify', 'settlement'], hostedGames: listed.map(fromHex), pubkey: new Uint8Array(32).fill(n) })),
    catalogSeats: async () => FIVE, chainSeats: async () => FIVE, localCount: 1, devOf: { nextblock: DEV }, donationSetAt: () => new Uint8Array(32), now: () => nowMs,
    say: (o) => said.push(o), ...(pin ? { pinnedFor: (game, slot) => (slot === DAY ? { gameId: fromHex(pin), fields: { gameId: fromHex(pin) } } : null) } : {}),
    ...(builtin ? { builtinFor: () => ({ gameId: fromHex(builtin), fields: { gameId: fromHex(builtin) } }) } : {}),
    decode: (bytes) => manifests.find((g) => g.id === toHex(bytes)).m, idOf: (m) => fromHex(manifests.find((g) => g.m === m).id), manifestSigned: () => true, blockHashOf,
    fetchFn: async (url) => (url.endsWith('/games') ? { ok: true, json: async () => ({ games: manifests.map((g) => ({ id: g.id, manifest: g.id })) }) } : { ok: true, arrayBuffer: async () => hdr.buffer.slice(0) }) });
  Object.assign(w.opts, { gridBase: gb.gridBase, seatCatalog: gb.seatCatalog,
    seriesInfoOf: async (id) => { const game = held[parseInt(id.slice(0, 2), 16)]; return game ? { creator: toHex(ORDER[0]), gameId: game, firstCloseMs: NEXT + 45000 } : null; } });
  const run = async () => { const st = await createDayDuty(w.opts).look(); const day = st.days[new Date(NEXT).toISOString().slice(0, 10)];
    return { day, state: st, said, built: w.did.published.filter((p) => p.marker.slot === DAY && p.marker.tag === tagOf('nextblock-day-emergency')).map((p) => toHex(p.kind.fields.gameId)) }; };
  return { ...w, run, hash };
}

// ONE DUTY LOOKING EVERY `stepMs` from `fromMs` (12:30Z: the hours of the day's regular posting are over), `at(nowMs)` the world then -> its first emergency grid of the day: when, its game, its first start
async function firstEmergency(at, fromMs = NEXT - 11.5 * H, toMs = NEXT + 6 * H, stepMs = 15 * MIN) {
  let nowMs = fromMs, w = versionWorld({ nowMs, ...at(nowMs) });
  const now = (k) => (...a) => w.opts[k](...a);
  const duty = createDayDuty({ ...w.opts, now: () => nowMs, chain: { ...w.opts.chain, view: () => w.opts.chain.view() }, ...Object.fromEntries(['chainCall', 'gridBase', 'openGrid', 'fetchFn', 'seatCatalog', 'seriesInfoOf'].map((k) => [k, now(k)])) });
  for (; nowMs < toMs; nowMs += stepMs) {
    const o = at(nowMs);
    w = versionWorld({ nowMs, ...o, grids: (o.grids || [[OWN16, T0 + 20 * MIN]]).filter(([, t]) => t <= nowMs) });
    await duty.look();
    const p = w.did.published.find((x) => x.marker.slot === DAY && x.marker.tag === tagOf('nextblock-day-emergency'));
    if (p) return { at: hhmm(nowMs), game: toHex(p.kind.fields.gameId).slice(0, 2), start: hhmm(p.firstCloseMs - 45000) };
  }
  return null;
}
const OWN16 = markerTx('nextblock-day', S16), hhmm = (ms) => `${ms < NEXT ? '' : '+1 '}${new Date(ms).toISOString().slice(11, 16)}`;

test('#7678 a day whose own grid the seats draw gets no emergency grid of a newer listed version, at any pass from 4 h before it to its end', async () => {
  const posted = [], notDrawable = [];
  for (let nowMs = NEXT - 4 * H; nowMs < NEXT + 24 * H; nowMs += 30 * MIN) {
    const { day, state, built } = await versionWorld({ nowMs, rounds: () => comingRows(V16, nowMs) }).run(), at = new Date(nowMs).toISOString();
    assert.equal(state.ready.ok, true, state.ready.why);
    if (built.length) posted.push(`${at} ${built[0].slice(0, 4)}: ${day.emergency.why}`);
    if (comingRows(V16, nowMs).length && day.state !== 'drawable') notDrawable.push(`${at}: ${day.why}`);
  }
  assert.deepEqual(posted, []);
  assert.deepEqual(notDrawable, []);
});

test('#7678 the day\'s own grid listed by no seat 1 h before it: an emergency grid at that grid\'s version, not at the newer one', async () => {
  const nowMs = NEXT - H, alone = await versionWorld({ nowMs }).run();
  assert.deepEqual(alone.built, [V16], JSON.stringify(alone.day));
  assert.match(alone.day.emergency.why, /5 of 5 seats answered, none lists its rounds/);
  // an emergency grid of the newer version stands beside it, first in the chain: the day's own is still the primary's
  const both = await versionWorld({ nowMs, grids: [[markerTx('nextblock-day-emergency', S17), T0 + 10 * MIN], [markerTx('nextblock-day', S16), T0 + 20 * MIN]] }).run();
  assert.deepEqual(both.built, [V16], JSON.stringify(both.day));
  // so it is when every seat lists the newer one's rounds, not drawn
  const outvoted = await versionWorld({ nowMs, grids: [[markerTx('nextblock-day-emergency', S17), T0 + 10 * MIN], [markerTx('nextblock-day', S16), T0 + 20 * MIN]],
    rounds: () => comingRows(V17, nowMs, (id, ms) => ({ ...drawnRow(id, ms), committee: { drawn: false, why: 'no committee' } })) }).run();
  assert.deepEqual(outvoted.built, [V16], JSON.stringify(outvoted.day));
  // and this node's own dead posting names the version too
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  keptPosting(dir, { slot: DAY, txid: 'c1'.repeat(32), gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT });
  const w = versionWorld({ nowMs: NEXT - 10 * H, grids: [], dir });
  w.opts.walletRpc = async () => ({ confirmations: -1 });
  assert.deepEqual((await w.run()).built, [V16]);
});

test('#7678 the day\'s own version no longer listed by the census: the emergency grid takes the newest, and the status says so', async () => {
  const w = versionWorld({ nowMs: NEXT - H, listed: [V17] }), { day, built } = await w.run();
  assert.deepEqual(built, [V17]);
  assert.match(day.emergency.versionWhy, /version 17, the newest: the day's own 16 \(1616\w+\) cannot be posted/);
  assert.match((await w.run()).day.postings[0].versionWhy, /the day's own 16/, 'kept with the posting');
  // a census that could not be read says nothing of the version: nothing is posted this pass
  assert.deepEqual((await versionWorld({ nowMs: NEXT - H, listed: null }).run()).built, []);
});

test('#7678 in place of the day\'s own version: only a version the seats list, none above the one the operator names, both versions in one log line', async () => {
  const gone = (o) => versionWorld({ nowMs: NEXT - H, ...o }).run();
  // no version is listed: neither the pin nor the built-in stands in, on a seat (which has neither) or a runner
  for (const o of [{}, { builtin: V17 }, { pin: V17 }]) {
    const r = await gone({ listed: [], ...o });
    assert.equal(r.state.mine.length, 0);
    assert.match(r.day.emergency.failed, /the day's own 16 \(1616\w+\) cannot be posted .*, nor any listed version/);
  }
  // the operator names 16 for the day: not 17, but an older listed one; names 17: 17
  const barred = await gone({ listed: [V17], pin: V16 });
  assert.deepEqual(barred.built, []); assert.match(barred.day.emergency.failed, /nor any listed version up to 16, which the operator names/);
  assert.deepEqual((await gone({ listed: [V15, V17], pin: V16 })).built, [V15]);
  assert.deepEqual((await gone({ listed: [V15, V17], pin: V17 })).built, [V17]);
  // a named version no seat lists: what is above it is not known
  const unknown = await gone({ listed: [V17], pin: '18'.repeat(32) });
  assert.deepEqual(unknown.built, []); assert.match(unknown.day.emergency.failed, /no seat lists the version the operator names \(1818/);
  const line = (await gone({ listed: [V17] })).said.filter((l) => l.versionWhy);
  assert.equal(line.length, 1);
  console.log('  LOG #7678:', JSON.stringify(line[0]));
  assert.deepEqual([line[0].version, line[0].dayGame, line[0].gameId], [17, V16.slice(0, 16), V17.slice(0, 16)]);
  assert.match(line[0].versionWhy, /^version 17, the newest: the day's own 16 /);
});

test('#7678 a day nothing was posted for gets the newest version; one whose grid only the seats still show is covered', async () => {
  const nowMs = NEXT + 8 * H;
  assert.deepEqual((await versionWorld({ nowMs, grids: [] }).run()).built, [V17]);
  // the marker is older than the 300 blocks this node reads: the seats draw the running grid of the older version
  const shown = await versionWorld({ nowMs, grids: [], rounds: () => comingRows(V16, nowMs) }).run();
  assert.deepEqual([shown.built, shown.day.state], [[], 'drawable']);
  // so is one covered by its backup grid alone
  const backup = txOf([backupMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(new Uint8Array(32).fill(S16))]);
  const w = versionWorld({ nowMs: NEXT - H, grids: [[backup, T0 + 12 * H]] });
  w.opts.seriesInfoOf = async () => ({ creator: toHex(ORDER[1]), gameId: V16, firstCloseMs: NEXT + 45000 });
  assert.deepEqual((await w.run()).built, [V16]);
});

test('#7678 no answer, a seat still reading its chain, and seats that list nothing are told apart: only the last posts', async () => {
  const nowMs = NEXT - H, say = async (rounds) => { const r = await versionWorld({ nowMs, rounds }).run(); return { built: r.built, why: r.day.why }; };
  const silent = await say(() => null);
  assert.deepEqual(silent.built, []); assert.match(silent.why, /no seat answered \(0 of 5\)/);
  const reading = await say((i) => (i < 3 ? comingRows(V16, nowMs, unreadRow) : []));
  assert.deepEqual(reading.built, []); assert.match(reading.why, /5 of 5 seats answered, 3 still reading their chain/);
  const none = await say((i) => (i < 2 ? comingRows(V16, nowMs, unreadRow) : []));
  assert.deepEqual(none.built, [V16]); assert.match(none.why, /5 of 5 seats answered, none lists its rounds, 2 still reading/);
});

test('#7678 seats that go on reading their chain hold the emergency grid no longer than 30 min from when they began', async () => {
  const from = (ms, seats) => (nowMs) => ({ rounds: (i) => (nowMs >= ms && i < seats ? comingRows(V16, nowMs, unreadRow) : []) });
  assert.deepEqual(await firstEmergency(from(0, 5)), { at: '23:00', game: '16', start: '+1 02:31' }, 'reading since the seats list the day: nothing is lost');
  assert.deepEqual(await firstEmergency(from(0, 3)), { at: '23:00', game: '16', start: '+1 02:31' }, '3 reading, 2 list none');
  assert.equal((await firstEmergency(from(NEXT - 75 * MIN, 5))).at, '23:15');
  assert.equal((await firstEmergency((nowMs) => (nowMs < NEXT - H ? { rounds: () => comingRows(V16, nowMs) } : from(0, 5)(nowMs)))).at, '23:30', 'restarted as the hour came');
  assert.equal((await firstEmergency((nowMs) => (nowMs < NEXT - 15 * MIN ? { rounds: () => comingRows(V16, nowMs) } : from(0, 5)(nowMs)))).at, '+1 00:15', 'a drawn day whose seats all restart');
  const again = (nowMs) => (nowMs < NEXT - 2.5 * H || nowMs >= NEXT - 15 * MIN ? from(0, 5)(nowMs) : { rounds: () => comingRows(V16, nowMs) });
  assert.equal((await firstEmergency(again)).at, '+1 00:15', 'the same after they had read once before');
  // 3 and 2 of 5 reading in turn, 20 min each, 3 answers without its rounds needed: rank 1 posts its 20 min after the hour, as beside seats that read all the time
  const turns = (nowMs) => ({ local: [ORDER[1]], rounds: (i) => (i < (Math.floor(nowMs / (20 * MIN)) % 2 ? 3 : 2) ? comingRows(V16, nowMs, unreadRow) : []) });
  assert.equal((await firstEmergency(turns, NEXT - 3 * H, NEXT + 6 * H, 10 * MIN)).at, '23:20');
});

test('#7678 the day\'s primary out of the blocks read, an emergency grid of the newer version in them: the older one drawn covers the day', async () => {
  const nowMs = NEXT + 8 * H, em = [markerTx('nextblock-day-emergency', S17), T0 + 23 * H], rounds = () => comingRows(V16, nowMs);
  const { built, day } = await versionWorld({ nowMs, grids: [em], rounds }).run();
  assert.deepEqual([built, day.state], [[], 'drawable']);
  // the newest version's rounds drawn cover the day of an older primary too
  const newer = await versionWorld({ nowMs, rounds: () => comingRows(V17, nowMs) }).run();
  assert.deepEqual([newer.built, newer.day.state], [[], 'drawable']);
  // with the primary seen, a drawn leftover of an older version does not hide that it is dead
  const left = await versionWorld({ nowMs: NEXT - H, rounds: () => comingRows(V15, NEXT - H) }).run();
  assert.deepEqual(left.built, [V16], JSON.stringify(left.day));
});

test('#7678 a grid whose series no seat gives the line of is unknown: it waits until 8 h before the day, and the day loses no round', async () => {
  const held = {}, waits = await versionWorld({ nowMs: NEXT - 9 * H, held }).run();
  assert.deepEqual(waits.built, [], JSON.stringify(waits.day));
  assert.match(waits.day.emergency.waits, /version is not known .*: until .*T16:00:00/);
  assert.deepEqual(await firstEmergency(() => ({ held })), { at: '16:00', game: '17', start: '+1 00:00' });
  assert.equal(await firstEmergency((nowMs) => ({ held: nowMs < NEXT - 9 * H ? {} : undefined, rounds: () => comingRows(V16, nowMs) })), null, 'its line read meanwhile');
  // at the hour the seats list rounds, those say its version, drawn or not
  const nowMs = NEXT - H, undrawn = (id, ms) => ({ ...drawnRow(id, ms), committee: { drawn: false, why: 'no committee' } });
  const drawn = await versionWorld({ nowMs, held, rounds: () => comingRows(V16, nowMs) }).run();
  assert.deepEqual([drawn.built, drawn.day.state], [[], 'drawable']);
  assert.deepEqual((await versionWorld({ nowMs, held, rounds: () => comingRows(V16, nowMs, undrawn) }).run()).built, [V16]);
  // seats that list them and still read their chain are asked again for 30 min (#7703), then it is posted
  assert.deepEqual((await versionWorld({ nowMs, held, rounds: () => comingRows(V16, nowMs, unreadRow) }).run()).built, []);
  const late = await firstEmergency((t) => ({ held, rounds: () => comingRows(V16, t, unreadRow) }), nowMs);
  assert.deepEqual([late.at, late.game], ['23:30', '16']);
  // beside a primary that is read there is no wait: this node's own, dead
  const dir = mkdtempSync(join(tmpdir(), 'duty-'));
  keptPosting(dir, { slot: DAY, txid: 'c1'.repeat(32), gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT });
  const dead = versionWorld({ nowMs: NEXT - 9 * H, held, dir });
  dead.opts.walletRpc = async () => ({ confirmations: -1 });
  assert.deepEqual((await dead.run()).built, [V16]);
  // a series read and of another day is no unknown grid
  const w = versionWorld({ nowMs: NEXT - 9 * H });
  w.opts.seriesInfoOf = async () => ({ creator: toHex(ORDER[0]), gameId: V16, firstCloseMs: T0 + 45000 });
  assert.deepEqual((await w.run()).built, [V17]);
});

// THE DAY FROM `fromMs` TO 8 H INTO IT, one duty looking every 30 min: what it posts is in the next block and drawn by every seat. `rounds(i, nowMs)` what
// seat i lists until then -> the games it posted, the first one's start, the last state of the day
async function dayWalk({ fromMs, grids, rounds, ownDead }) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-')), posted = [];
  if (ownDead) keptPosting(dir, { slot: DAY, txid: 'c1'.repeat(32), gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT });
  let nowMs = fromMs, w = null, state = null;
  const world2 = () => { const v = versionWorld({ nowMs, dir, grids: [...grids, ...posted.map((p) => [p.tx, p.atMs + 10 * MIN])].filter(([, t]) => t <= nowMs),
    rounds: (i) => (posted.length ? comingRows(posted[0].game, nowMs) : rounds(i, nowMs)) });
  v.opts.walletRpc = async (m, [txid]) => ({ confirmations: txid === 'c1'.repeat(32) ? -1 : 1 });
  const open = v.opts.openGrid, call = v.opts.chainCall;
  v.opts.chainCall = async (m, p) => (m === 'getblockhash' ? v.hash : call(m, p));   // the census block of what it posts stays in the chain
  v.opts.openGrid = async (kind, o) => { const g = await open(kind, o), { marker } = v.did.published.at(-1);
    if (marker.slot !== DAY || marker.tag !== tagOf('nextblock-day-emergency')) return g;   // the next day's own grid, posted from 00:00Z on
    const tx = markerTx('nextblock-day-emergency', 0x70); posted.push({ tx, atMs: nowMs, game: toHex(kind.fields.gameId), startMs: Number(o.firstCloseMs) - 45000 });
    return { ok: true, txid: tx.txid, series: ['70'.repeat(32)], lines: ['line'], rounds: o.slots }; };
  return v; };
  w = world2();
  const now = (k) => (...a) => w.opts[k](...a);
  // a new duty each run, its seats' rounds read again at every look
  const duty = createDayDuty({ ...w.opts, now: () => nowMs, chain: { ...w.opts.chain, view: () => w.opts.chain.view() }, ...Object.fromEntries(['chainCall', 'walletRpc', 'gridBase', 'openGrid', 'fetchFn', 'seatCatalog', 'seriesInfoOf'].map((k) => [k, now(k)])) });
  for (; nowMs <= NEXT + 8 * H; nowMs += 30 * MIN) { w = world2(); state = (await duty.look()).days[new Date(NEXT).toISOString().slice(0, 10)].state; }
  return { games: posted.map((p) => p.game.slice(0, 2)).join(), atMs: posted.length ? posted[0].atMs : null, startMs: posted.length ? posted[0].startMs : null, state };
}

test('#7678 a marker whose series cannot be read changes only the time of an emergency grid, never whether there is one, how many or which version', async () => {
  const undrawn = (id, ms) => ({ ...drawnRow(id, ms), committee: { drawn: false, why: 'no committee' } });
  const seats = (n, row) => (i, nowMs) => (i < n ? comingRows(V16, nowMs, row) : []);
  const GRIDS = { 'nothing posted': {}, 'own primary dead': { ownDead: true }, 'primary of 16': { grids: [[OWN16, T0 + 20 * MIN]] },
    'emergency grid of 16': { grids: [[markerTx('nextblock-day-emergency', S16), T0 + 20 * MIN]] }, 'emergency grid of 17': { grids: [[markerTx('nextblock-day-emergency', S17), T0 + 20 * MIN]] } };
  const LISTED = { none: () => [], 'one seat': seats(1, undrawn), 'a majority': seats(3, undrawn), 'drawn': seats(5, drawnRow), 'one seat, drawn': seats(1, drawnRow), 'all reading': seats(5, unreadRow) };
  const UNREAD = { primary: [markerTx('nextblock-day', 0x99), T0 + 30 * MIN], emergency: [markerTx('nextblock-day-emergency', 0x99), T0 + 30 * MIN] };
  const wrong = [], games = {}, byMs = NEXT - 8 * H;
  for (const [from, fromMs] of [['12:30', NEXT - 11.5 * H], ['22:00', NEXT - 2 * H]]) for (const [g, { grids = [], ownDead }] of Object.entries(GRIDS)) for (const [l, rounds] of Object.entries(LISTED)) {
    const name = `from ${from}, ${g}, listed by ${l}`, without = await dayWalk({ fromMs, grids, rounds, ownDead });
    games[name] = without.games;
    for (const [kind, marker] of Object.entries(UNREAD)) {
      const r = await dayWalk({ fromMs, grids: [...grids, marker], rounds, ownDead });
      const same = r.games === without.games && r.state === without.state && (r.atMs === null || (r.atMs >= without.atMs && r.atMs <= Math.max(without.atMs, byMs) && r.startMs <= Math.max(without.startMs, NEXT)));
      if (!same) wrong.push(`${name}, unread ${kind} marker: ${JSON.stringify(r)}, without it ${JSON.stringify(without)}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(games['from 22:00, nothing posted, listed by one seat'], '17');
  assert.equal(games['from 22:00, nothing posted, listed by a majority'], '16');
  assert.equal(games['from 22:00, emergency grid of 16, listed by none'], '16');
  assert.equal(games['from 22:00, emergency grid of 17, listed by a majority'], '16');
  assert.equal(games['from 22:00, primary of 16, listed by drawn'], '');
});

test('#7678 of two primaries of a day the one in the earlier block names its version, one in no block last', async () => {
  const two = (a, b) => versionWorld({ nowMs: NEXT - H, grids: [[markerTx('nextblock-day', a), T0 + 20 * MIN], [markerTx('nextblock-day', b), T0 + 50 * MIN]] }).run();
  assert.deepEqual((await two(S16, S17)).built, [V16]);
  assert.deepEqual((await two(S17, S16)).built, [V17]);
  const at = (height, gameId) => ({ kind: GRID.PRIMARY, gameId, height });
  assert.equal(dayGrid([at(null, V17), at(9, V16)]).gameId, V16);
});

test('#7678 a seat\'s rows are found whatever the case of their game id, and a round that starts as the day ends is not the day\'s', () => {
  const of = (id, ms) => drawCount([{ rounds: [drawnRow(id, ms)] }], { gameId: 'ab'.repeat(32), fromMs: NEXT, toMs: NEXT + 24 * H }).of;
  assert.deepEqual([of('AB'.repeat(32), NEXT), of('ab'.repeat(32), NEXT + 24 * H - 1), of('ab'.repeat(32), NEXT + 24 * H)], [1, 1, 0]);
});

// WHAT ONE DAY COSTS: one duty (or, `restart`, a new one each pass) looking from 12:30Z to the day's end, every minute for `everyMinMs` after
// the start and after each grid it pays for, else every 10 min. `fate(game, n)` what the seats do with the n-th grid it pays for of that version (0: the
// day's own): 'drawn', 'undrawn', 'unlisted' (none lists it), 'refused', 'dies' (never mined). `wipe`: the duty's folder is empty after its first grid.
// `others`: the grids of `chain` are another node's, and refused. `took`: how many of 5 seats take a line
// -> the versions it paid for, in order, the first starts, and the last status of the day
async function dayPaid({ fate, own = false, grids = [], restart = false, wipe = false, upgradeDay = null, listed = undefined, pin = null, everyMinMs = 0, others = false, took = 5 }) {
  const posted = [], held = { [S16]: V16, [S17]: V17 }, byteOf = (id) => parseInt(id.slice(0, 2), 16);
  let dir = mkdtempSync(join(tmpdir(), 'duty-')), nowMs = NEXT - 11.5 * H, w = null, duty = null, last = null, wiped = false, madeAt = -1, madeMs = 0;
  if (own) keptPosting(dir, { slot: DAY, txid: OWN16.txid, series: [toHex(new Uint8Array(32).fill(S16))], gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT, postedAtMs: T0 + H });
  const ownDies = own && fate(V16, 0) === 'dies', chain = ownDies ? [] : own ? [[OWN16, T0 + 20 * MIN]] : grids;
  const rowsOf = (id, n, fromMs) => { const f = fate(id, n); return ['refused', 'unlisted', 'dies'].includes(f) || nowMs < fromMs - 3 * H ? []
    : comingRows(id, Math.max(nowMs, fromMs), f === 'drawn' ? drawnRow : (g, ms) => ({ ...drawnRow(g, ms), committee: { drawn: false, why: 'no committee' } })); };
  const fateOfSeries = (id) => { const p = posted.find((x) => x.byte === byteOf(id)); return p ? fate(p.game, p.n) : others ? 'refused' : fate(held[byteOf(id)], 0); };
  const make = () => { const block = nowMs - nowMs % (10 * MIN), alive = posted.filter((p) => fate(p.game, p.n) !== 'dies'), pool = alive.filter((p) => p.atMs + 10 * MIN > block);
    const v = versionWorld({ nowMs, dir, held, listed, pin, ...(others ? { local: [ORDER[0]] } : {}), grids: [...chain, ...alive.map((p) => [p.tx, p.atMs + 10 * MIN])].filter(([, t]) => t <= block),
      rounds: () => [...(chain.length && !others ? rowsOf(V16, 0, NEXT) : []), ...posted.flatMap((p) => rowsOf(p.game, p.n, p.startMs))] });
    const open = v.opts.openGrid, call = v.opts.chainCall, info = v.opts.seriesInfoOf;
    v.opts.chainCall = async (m, p) => { const t = m === 'getrawtransaction' && pool.find((x) => x.tx.txid === p[0]);
      return m === 'getblockhash' ? v.hash : m === 'getrawmempool' ? pool.map((x) => x.tx.txid) : t ? toHex(t.tx.raw) : call(m, p); };
    v.opts.walletRpc = async (m, [txid]) => ({ confirmations: ownDies && txid === OWN16.txid || posted.some((p) => p.tx.txid === txid && fate(p.game, p.n) === 'dies') ? -1 : 1 });
    if (upgradeDay) v.opts.upgradeDay = [{ ok: true, name: 'nextblock', dayStartMs: NEXT }];
    if (others) v.opts.seriesInfoOf = async (id) => { const i = await info(id); return i && byteOf(id) < 0x70 ? { ...i, creator: toHex(ORDER[1]) } : i; };
    v.opts.postSeries = async () => ({ took, of: 5, refused: [] });
    v.opts.seriesRefused = async (ids) => (ids.length && ids.every((id) => fateOfSeries(id) === 'refused') ? 'its core does not run that config' : null);
    v.opts.openGrid = async (kind, o) => { const g = await open(kind, o), { marker } = v.did.published.at(-1);
      if (marker.slot !== DAY || marker.tag !== tagOf('nextblock-day-emergency')) return g;
      const byte = 0x70 + posted.length, tx = markerTx('nextblock-day-emergency', byte), game = toHex(kind.fields.gameId);
      held[byte] = game; posted.push({ tx, byte, atMs: nowMs, game, n: posted.filter((p) => p.game === game).length + 1, startMs: Number(o.firstCloseMs) - 45000 });
      return { ok: true, txid: tx.txid, series: [toHex(new Uint8Array(32).fill(byte))], lines: ['line'], rounds: o.slots }; };
    return v; };
  const now = (k) => (...a) => w.opts[k](...a);
  for (; nowMs < NEXT + 24 * H && posted.length < 20; nowMs += nowMs < (posted.length ? posted.at(-1).atMs : NEXT - 11.5 * H) + everyMinMs ? MIN : 10 * MIN) {
    if (wipe && posted.length && !wiped) { wiped = true; dir = mkdtempSync(join(tmpdir(), 'duty-')); duty = null; }
    if (nowMs >= madeMs + 10 * MIN || posted.length !== madeAt) { w = make(); madeAt = posted.length; madeMs = nowMs; }   // a block every 10 min
    if (!duty || restart) duty = createDayDuty({ ...w.opts, now: () => nowMs, chain: { ...w.opts.chain, view: () => w.opts.chain.view() }, ...Object.fromEntries(['chainCall', 'walletRpc', 'gridBase', 'openGrid', 'fetchFn', 'seatCatalog', 'seriesInfoOf', 'seriesRefused'].map((k) => [k, now(k)])) });
    last = (await duty.look()).days[new Date(NEXT).toISOString().slice(0, 10)] || last;
  }
  return { paid: posted.map((p) => p.game.slice(0, 2)).join(' '), starts: posted.map((p) => hhmm(p.startMs)), gapMin: posted.slice(1).map((p, i) => (p.atMs - posted[i].atMs) / MIN), last };
}

test('#7678 a version whose grid of the day the seats refuse is paid for once, one they do not draw or list at most twice, and the newest takes its place', async () => {
  const fates = (a, b) => (id) => (id === V16 ? a : b), of16 = [[OWN16, T0 + 20 * MIN]], em = (b) => [markerTx('nextblock-day-emergency', b), T0 + 20 * MIN];
  const got = {}, want = {}, stopped = [];
  const day = async (name, paid, o) => { const r = await dayPaid(o); got[name] = r.paid; want[name] = paid; return r; };
  for (const [how, first, newest] of [['refused', '', '17'], ['undrawn', '16 ', '17 17'], ['unlisted', '16 ', '17 17']]) {
    // (the day's own refused says it of the version before anything is paid)
    const only16 = how === 'refused' ? '' : '16 16', both = fates(how, how);
    await day(`own 16 ${how}, 17 drawn`, `${first}17`, { own: true, fate: fates(how, 'drawn') });
    for (const o of [{}, { restart: true }, { took: 4 }]) {
      const r = await day(`own 16 and 17 ${how} ${JSON.stringify(o)}`, `${first}${newest}`, { own: true, fate: both, ...o });
      if (!/failed it already|no round fits/.test(String(r.last.emergency && (r.last.emergency.failed || r.last.emergency.plan)))) stopped.push(`${how}: ${JSON.stringify(r.last.emergency)}`);
    }
    await day(`a primary of 16 by a marker, 16 and 17 ${how}`, `${first}${newest}`, { grids: of16, fate: both });
    await day(`nothing posted, 17 ${how}`, newest, { fate: both });
    await day(`16 ${how}, 16 the newest`, only16, { own: true, listed: [V16], fate: both });
    await day(`16 ${how}, the operator names 16`, only16, { own: true, pin: V16, fate: both });
  }
  await day('all refused, the folder empty after the first', '17', { own: true, wipe: true, fate: fates('refused', 'refused') });
  await day('other nodes\' grids of 16 and 17 refused, a good 17 not', '17', { grids: [em(S16), em(S17)], others: true, fate: fates('drawn', 'drawn') });
  await day('drawn', '', { own: true, fate: fates('drawn', 'drawn') });
  await day('a named upgrade day, 17 drawn', '17', { own: true, upgradeDay: true, fate: fates('drawn', 'drawn') });
  await day('a named upgrade day, all refused', '17', { own: true, upgradeDay: true, fate: fates('refused', 'refused') });
  assert.deepEqual(got, want);
  assert.deepEqual(stopped, [], 'the status says why nothing more is posted');
});

test('#7678 a first emergency grid the seats did not draw or list for a passing reason is followed by one that gives the day its rounds', async () => {
  for (const how of ['undrawn', 'unlisted']) for (const [name, o, paid] of [['16 is the newest', { own: true, listed: [V16] }, '16 16'], ['17 is the newest', { own: true }, '16 17'], ['nothing posted', {}, '17 17']]) {
    const r = await dayPaid({ ...o, fate: (id, n) => (n === 0 ? 'dies' : n === 1 && id === (paid.startsWith('16') ? V16 : V17) ? how : 'drawn') });
    assert.deepEqual([r.paid, r.last.state], [paid, 'drawable'], `${how}, ${name}`);
  }
});

test('#7678 a node pays for at most six emergency and upgrade grids of a day, dead ones included, and waits 30 min after one that died', async () => {
  const dies = () => 'dies', wrong = [];
  for (const [name, o, paid] of [['a day of 16', { own: true, fate: dies }, '16 16 16 16 16 16'], ['a restart each pass', { own: true, restart: true, fate: dies }, '16 16 16 16 16 16'],
    ['nothing posted', { fate: dies }, '17 17 17 17 17 17'], ['a named upgrade day', { own: true, upgradeDay: true, fate: dies }, '17 17 17 17 17 17'],
    ['a named upgrade day of a live 16', { own: true, upgradeDay: true, fate: (id) => (id === V16 ? 'drawn' : 'dies') }, '17 17'],
    ['both refused', { own: true, fate: () => 'refused' }, '17'], ['16 refused, 17 dies', { own: true, fate: (id) => (id === V16 ? 'refused' : 'dies') }, '17 17 17 17 17 17']]) {
    const r = await dayPaid({ ...o, everyMinMs: 2 * H });
    if (r.paid !== paid || r.gapMin.some((x) => x < 30 || x > 32)) wrong.push(`${name}: ${r.paid}, ${r.gapMin} min between them`);
    if (paid.length > 5 && !/paid for 6 emergency and upgrade grids/.test(String(r.last.emergency && r.last.emergency.off))) wrong.push(`${name}: the status says ${JSON.stringify(r.last.emergency)}`);
  }
  assert.deepEqual(wrong, []);
});

test('#7678 an older grid that fewer than half of the seats draw does not bring about an upgrade grid', async () => {
  const nowMs = NEXT + 2 * H, row = (id, ms) => ({ ...drawnRow(id, ms), committee: { drawn: false, why: 'no committee' } });
  const built = async (rounds) => { const w = versionWorld({ nowMs, grids: [], rounds }); w.opts.upgradeDay = [{ ok: true, name: 'nextblock', dayStartMs: NEXT }]; const r = await w.run(); return [r.built.join(), r.state.wouldPost.length]; };
  assert.deepEqual(await built((i) => (i === 0 ? comingRows(V16, nowMs) : [])), ['', 0], 'one seat lists it');
  assert.deepEqual(await built((i) => (i < 2 ? comingRows(V16, nowMs) : i === 2 ? comingRows(V16, nowMs, row) : [])), ['', 0], 'three list it, two draw it');
  assert.deepEqual(await built((i) => (i < 3 ? comingRows(V16, nowMs) : [])), [V17, 0], 'three draw it');
});

test('#7678 a named upgrade day gets one grid of the newest version, also when its own grid is out of the blocks read, cannot be read or is dead', async () => {
  const wrong = [], own = [[OWN16, T0 + 20 * MIN]], unread = [[markerTx('nextblock-day', 0x99), T0 + 20 * MIN]];
  for (const blockMs of [2 * MIN, 5 * MIN, 10 * MIN]) for (const nowMs of [NEXT - 2 * H, NEXT + 2 * H]) for (const [name, grids] of [['read', own], ['cannot be read', unread], ['no marker', []], ['dead', null]]) {
    const dir = mkdtempSync(join(tmpdir(), 'duty-'));
    if (!grids) keptPosting(dir, { slot: DAY, txid: 'c1'.repeat(32), gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT });
    const w = versionWorld({ nowMs, dir, blockMs, grids: grids || [], rounds: () => (grids ? comingRows(V16, nowMs) : []) });
    if (!grids) w.opts.walletRpc = async () => ({ confirmations: -1 });
    w.opts.upgradeDay = [{ ok: true, name: 'nextblock', dayStartMs: NEXT }];
    const { built, day } = await w.run();
    if (built.join() !== V17) wrong.push(`a block every ${blockMs / MIN} min, ${hhmm(nowMs)}, ${name}: ${built.map((x) => x.slice(0, 2))} ${day.state}`);
    // the newest version's rounds drawn: nothing more is posted
    if (grids) { const done = versionWorld({ nowMs, blockMs, grids, rounds: () => [...comingRows(V16, nowMs), ...comingRows(V17, nowMs)] }); done.opts.upgradeDay = w.opts.upgradeDay;
      const more = (await done.run()).built; if (more.length) wrong.push(`a block every ${blockMs / MIN} min, ${hhmm(nowMs)}, ${name}, the newest drawn too: ${more.length} posted`); }
  }
  assert.deepEqual(wrong, []);
});

// ---- kanban #7703 (third critic of #7621): one version a day, nothing paid twice after a replaced block, a stuck posting stops nobody
const OWN17 = markerTx('nextblock-day', S17), dayPosts = (w) => w.did.published.filter((p) => p.marker.slot === DAY).map((p) => p.marker.kind + toHex(p.kind.fields.gameId).slice(0, 2));
const backupOf = async (o, more = {}) => { const w = versionWorld({ nowMs: T0 + 4.5 * H, local: [ORDER[1]], ...o }); Object.assign(w.opts, { role: 'backup' }, more); const st = await createDayDuty(w.opts).look(); return { posts: dayPosts(w), why: st.error && st.error.why }; };

test('#7703 the day\'s backup grid is of the day\'s version when a newer one was listed after its primary, above it only when that one is no longer listed', async () => {
  const grids = [[OWN16, T0 + 20 * MIN]];
  assert.deepEqual((await backupOf({ grids })).posts, ['B16']);
  assert.deepEqual((await backupOf({ grids: [[OWN17, T0 + 20 * MIN]] })).posts, ['B17']);
  assert.deepEqual((await backupOf({ grids, listed: [V17] })).posts, ['B17'], 'the census lists the day\'s own version no longer');
  assert.deepEqual((await backupOf({ grids: [] })).posts, ['B17'], 'nothing is out: the newest');
  assert.deepEqual((await backupOf({ grids }, { upgradeDay: [{ ok: true, name: 'nextblock', dayStartMs: NEXT }] })).posts, ['B17'], 'an upgrade day the operator names');
  // a primary whose version cannot be read: no backup of a guessed version
  const unread = await backupOf({ grids, held: {} });
  assert.deepEqual(unread.posts, []);
  assert.match(unread.why, /whose version is not known here/);
});

test('#7703 the day\'s primary, posted after its backup, takes the backup\'s version', async () => {
  const w = versionWorld({ nowMs: T0 + 5.5 * H, grids: [[markerTx('nextblock-day', S16, backupMarkerOutput), T0 + 4 * H]] }), info = w.opts.seriesInfoOf, call = w.opts.chainCall;
  w.opts.chainCall = async (m, p) => (m === 'getblockhash' ? w.hash : call(m, p));   // the census block of what it posts stays in the chain
  w.opts.seriesInfoOf = async (id) => ({ ...await info(id), creator: toHex(ORDER[1]) });   // the backup is another node's than the primary's
  await createDayDuty(w.opts).look();
  assert.deepEqual(dayPosts(w), ['D16']);
});

test('#7703 a running day, every seat reading its chain again after a replaced block: no second grid, whatever the block rate', async () => {
  const got = {};
  for (const blockMs of [10 * MIN, 5 * MIN, 2 * MIN]) for (const [n, row] of [['view pending', unreadRow], ['drawn', drawnRow]]) for (const kept of [false, true]) {
    const nowMs = NEXT + 6 * H, dir = mkdtempSync(join(tmpdir(), 'duty-'));
    if (kept) keptPosting(dir, { slot: DAY, txid: OWN16.txid, series: [toHex(new Uint8Array(32).fill(S16))], gameId: V16, version: 16, committeeMs: NEXT - 12 * H, firstStartMs: NEXT, postedAtMs: T0 + H });
    const w = versionWorld({ nowMs, blockMs, dir, grids: [[OWN16, T0 + 20 * MIN]], rounds: () => comingRows(V16, nowMs, row) });
    w.opts.walletRpc = async () => ({ confirmations: 100 });
    const r = await w.run();
    if (r.built.length) got[`${blockMs / MIN} min, ${n}, ${kept ? 'own' : 'marker'}`] = `${r.built.map((x) => x.slice(0, 2))} ${r.day.emergency.why}`;
  }
  assert.deepEqual(got, {});
});

test('#7703 another node\'s emergency grid in the mempool holds the others back until its beacon came without it, and no longer', async () => {
  const tx = markerTx('nextblock-day-emergency', S16);
  const posts = async (committeeTimeMs) => {
    const nowMs = NEXT + 8 * H, w = versionWorld({ nowMs, grids: [], rounds: () => [] }), call = w.opts.chainCall, info = w.opts.seriesInfoOf;
    if (committeeTimeMs) w.opts.chainCall = async (m, p) => (m === 'getrawmempool' ? [tx.txid] : m === 'getrawtransaction' ? toHex(tx.raw) : call(m, p));
    await createDayDuty({ ...w.opts, seriesInfoOf: async (id) => { const i = await info(id); return i && { ...i, committeeTimeMs }; } }).look();
    return dayPosts(w).length;
  };
  assert.deepEqual([await posts(null), await posts(NEXT + 9 * H), await posts(NEXT + 7 * H)], [1, 0, 1], 'none in the mempool, one still in time, one past its committee time');
  // one whose committee time is far off is waited for 8 h from when it was first seen
  let nowMs = NEXT, w = null;
  const at = () => { w = versionWorld({ nowMs, grids: [], rounds: () => [] }); const call = w.opts.chainCall, info = w.opts.seriesInfoOf;
    w.opts.chainCall = async (m, p) => (m === 'getrawmempool' ? [tx.txid] : m === 'getrawtransaction' ? toHex(tx.raw) : call(m, p));
    w.opts.seriesInfoOf = async (id) => { const i = await info(id); return i && { ...i, committeeTimeMs: NEXT + 23 * H }; }; };
  at();
  const duty = createDayDuty({ ...w.opts, now: () => nowMs, chain: { ...w.opts.chain, view: () => w.opts.chain.view() }, ...Object.fromEntries(['chainCall', 'gridBase', 'openGrid', 'fetchFn', 'seatCatalog', 'seriesInfoOf'].map((k) => [k, (...a) => w.opts[k](...a)])) });
  let first = null;
  for (; nowMs < NEXT + 12 * H && first === null; nowMs += 30 * MIN) { at(); await duty.look(); if (dayPosts(w).length) first = (nowMs - NEXT) / H; }
  assert.equal(first, 8);
});

test('#8030 the node\'s poster picks no federation without a list of its guardians\' nodes, said once; regtest picks every one', async () => {
  const { createDutyPoster } = await import('../src/duty-poster.js');
  const { NETWORK_ID_REGTEST } = await import('../../arena-protocol/src/genesis-ids.js');
  const listed = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', unlisted = '17'.repeat(32);
  const federations = [listed, unlisted].map((federation) => ({ federation, status: 'OPEN' }));
  const seat = { port: 1, host: '127.0.0.1', endpoint: null, heldTemplates: () => [], nameFunded: () => {}, donationSetAt: () => new Uint8Array(32), nodeKey: KEYS[0] };
  const picked = async (network, env = {}) => {
    const said = [];
    const poster = createDutyPoster({ walletCall: () => async () => { throw new Error('no wallet'); }, networkIdHex: () => toHex(network), censusEntriesAt: async () => [],
      dutyCensus: async () => ({ ok: false, why: 'none' }), chainBlocks: async () => ({ blocks: [] }), dir: mkdtempSync(join(tmpdir(), 'duty-')), nodeSecret: new Uint8Array(32).fill(7),
      log: (line) => said.push(line), call: async () => { throw new Error('no chain'); }, env,
      fetchFn: async (u) => (String(u).endsWith('/federations') ? new Response(JSON.stringify({ federations })) : new Response('', { status: 404 })) });
    poster.attach(seat);
    try { await poster.fedsNow(); return { feds: await poster.fedsNow(), said: said.filter((l) => /whose guardians this node knows/.test(l)) }; }
    finally { poster.stop(); }
  };
  const live = await picked(NETWORK_ID_TESTNET4);
  assert.deepEqual(live.feds, [listed]);
  assert.equal(live.said.length, 1, live.said.join('\n'));
  assert.match(live.said[0], /1717171717171717/);
  // named by the operator: not picked either
  assert.deepEqual((await picked(NETWORK_ID_TESTNET4, { ARENA_DUTY_FEDERATIONS: unlisted })).feds, [listed]);
  const reg = await picked(NETWORK_ID_REGTEST);
  assert.deepEqual(reg.feds, [listed, unlisted]);
  assert.deepEqual(reg.said, []);
});
