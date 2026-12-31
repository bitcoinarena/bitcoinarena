// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DEAD DAY PRIMARY IS POSTED AGAIN (kanban #4900 Q2, RULED 2026-12-14; #4898: the 12-15 Orange Pill Run primary d8c04f4b died when its census block
// 166357 left the chain, its confirmed marker still counted as the day posted, and a day round has no emergency grid - ruling 12090 - so the day would
// have had no round). On a day round's clock the duty order posts the day's primary again while the committee time is an hour ahead; not later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { dutyDrawOrder, dutyMarkerOutput, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000, DAY = 20800, T0 = dayStartMs(DAY);
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);
const CLOCK = guard.dayClockOf(NETWORK_ID_TESTNET4, 86400000).clock;
const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
let nonce = 0;
function txOf(outputs) {
  const raw = fromHex(serializeUnsigned([{ txid: (++nonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null));
  return { raw, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
const ITEM = 'nextblock-day';

function world({ nowMs, dir, inBlocks, blockHash }) {
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  for (const { atMs, raw } of inBlocks) blocks.find((x) => x.t >= atMs).transactions.push(raw);
  const tip = firstHeight + blocks.length - 1;
  const did = { published: [] };
  const opts = {
    game: 'nextblock', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir, clock: CLOCK, emergencyOn: false,
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return blockHash[p[0]] || `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getbestblockhash') return toHex(Uint8Array.from(sha256(sha256(blocks[blocks.length - 1].header))).reverse());
      if (m === 'getmempoolancestors') return {};
      // a transaction in no block and not in the mempool: no output of it, and the node takes it again (kanban #6108)
      if (m === 'gettxout') return null;
      if (m === 'sendrawtransaction') return toHex(Uint8Array.from(parseTransaction(fromHex(p[0])).txid).reverse());
      throw new Error(`no ${m}`);
    },
    walletRpc: async () => { throw new Error('not the wallet\'s'); },
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 86400000, version: 2, id: GID, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => {
      const s = o2.extraOutputs[0].script;
      did.published.push({ marker: { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) },
        committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), entryAfterStartMs: Number(o2.entryAfterStartMs) });
      return { ok: true, txid: (did.published.length + 1).toString(16).padStart(64, 'e'), series: ['cd'.repeat(32)], lines: ['line'], rounds: 1 };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 2, dev: DEV }]]), devOf: { nextblock: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: () => {},
    creatorOf: async () => toHex(ORDER[0]),
  };
  return { opts, did };
}
// the day's primary, posted at 00:20Z: in a block, its census block since left by the chain
function deadPrimary(nowMs) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-4900-'));
  const pub = txOf([dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(5))]);
  const w = world({ nowMs, dir, inBlocks: [{ atMs: T0 + 20 * MIN, raw: pub.raw }], blockHash: { 1100: 'the-branch-the-chain-follows' } });
  writeFileSync(join(dir, `${ITEM}-${DAY}.json`), JSON.stringify({ item: ITEM, slot: DAY, target: new Date(dayStartMs(DAY + 1)).toISOString(), txid: pub.txid, series: ['ab'.repeat(32)],
    lines: ['line'], posted: null, emergency: false, gameId: GID, version: 2, censusHeight: 1100, censusHash: 'the-branch-we-left', committeeMs: dayStartMs(DAY + 1) - 12 * H,
    firstStartMs: dayStartMs(DAY + 1) }) + '\n');
  return { ...w, dir, pub };
}

test('#4900 Q2 a day primary whose census block left the chain does not count as posted: the duty node posts the day primary again, a new census, from the day start', async () => {
  const w = deadPrimary(T0 + 9 * H);
  const d = createDayDuty(w.opts);
  await d.look();   // judged dead
  await d.look();   // posted again
  assert.equal(w.did.published.length, 1, 'one re-post');
  const p = w.did.published[0];
  assert.deepEqual(p.marker, { kind: 'D', slot: DAY, tag: toHex(itemTag(ITEM)) }, 'the day\'s own marker, not an emergency grid\'s');
  assert.equal(p.committeeTimeMs, dayStartMs(DAY + 1) - CLOCK.committeeLeadMs);
  assert.equal(p.firstCloseMs - p.entryAfterStartMs, dayStartMs(DAY + 1), 'the round starts at the day start');
  const files = readdirSync(w.dir).sort();
  assert.ok(files.includes(`${ITEM}-${DAY}-dead1.json`), 'the dead primary kept aside: ' + files.join(','));
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 1, 'posted once');
});

test('#4900 Q2 no re-post within an hour of the committee time (ruling 12090: at the day start or not at all), and no emergency grid on a day clock', async () => {
  const w = deadPrimary(T0 + 11 * H + 5 * MIN);
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 0);
});

test('#4900 Q2 a primary whose census block the chain still holds is not posted again', async () => {
  const w = deadPrimary(T0 + 9 * H);
  w.opts.chainCall = ((orig) => async (m, p) => (m === 'getblockhash' && p[0] === 1100 ? 'the-branch-we-left' : orig(m, p)))(w.opts.chainCall);
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 0);
});

test('kanban #6108: a primary of the day this node saw in its mempool, now in no block and not in the mempool, is not answered with a second primary', async () => {
  // 2026-12-22 02:56Z: the first posting confirmed all the same, and the day had two day rounds
  let nowMs = T0 + 20 * MIN;
  const pub = txOf([dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(6))]);
  const { opts, did } = world({ nowMs: T0 + 3 * H, dir: mkdtempSync(join(tmpdir(), 'duty-6108-')), inBlocks: [], blockHash: {} });
  let pool = [pub.txid];
  const chainCall = opts.chainCall;
  Object.assign(opts, { local: new Set([toHex(ORDER[1])]), now: () => nowMs, chainCall: async (m, p) => (m === 'getrawmempool' ? pool : m === 'getrawtransaction' && p[0] === pub.txid ? toHex(pub.raw) : chainCall(m, p)) });
  const d = createDayDuty(opts);
  await d.look();
  nowMs = T0 + 2 * H;
  await d.look();
  assert.equal(did.published.length, 0, 'rank 1 is due, but the first posting is seen: the day is posted');
  pool = [];
  nowMs += MIN;
  await d.look();
  assert.equal(did.published.length, 0, 'the first posting only left this mempool: it can still confirm');
});

// THE HOLD OF A POSTING THAT LEFT (kanban #6108): rank 1's node saw the day's marker in its mempool at 00:20Z; goneAt() takes it out
async function seenThenGone({ creator = ORDER[0], item = ITEM, rpc = {}, change = [], at = T0 + 20 * MIN, markers = null, strangers = 0 } = {}) {
  const t = { ms: at, sent: [] };
  const pub = txOf([...(markers || [dutyMarkerOutput(DAY, item)]), seriesPublicationOutput(new Uint8Array(32).fill(7)), ...change]);
  // other people's markers of the day, in the mempool beside it (kanban #6108)
  const others = new Map(Array.from({ length: strangers }, (_, i) => txOf([dutyMarkerOutput(DAY, item), seriesPublicationOutput(new Uint8Array(32).fill(9)), { value: i + 1, script: fromHex(`0014${'22'.repeat(20)}`) }])).map((x) => [x.txid, x.raw]));
  const { opts, did } = world({ nowMs: T0 + 11 * H, dir: mkdtempSync(join(tmpdir(), 'duty-6108-')), inBlocks: [], blockHash: {} });
  const all = [pub.txid, ...others.keys()];
  let pool = all;
  const chainCall = opts.chainCall;
  const creatorOf = async (id) => (String(typeof id === 'string' ? id : toHex(id)).startsWith('0909') ? '99'.repeat(32) : toHex(creator));
  Object.assign(opts, { local: new Set([toHex(ORDER[1])]), now: () => t.ms, creatorOf, chainCall: async (m, p) => {
    if (m === 'getrawmempool') return pool;
    if (m === 'getrawtransaction' && p[0] === pub.txid) return toHex(pub.raw);
    if (m === 'getrawtransaction' && others.has(p[0])) return toHex(others.get(p[0]));
    if (m === 'sendrawtransaction') t.sent.push(p[0]);
    if (rpc[m]) return rpc[m](p);
    return chainCall(m, p);
  } });
  const d = createDayDuty(opts);
  await d.look();
  const lookAt = async (ms) => { t.ms = ms; await d.look(); return did.published.length; };
  const held = () => d.state().markers.some((m) => m.txid === pub.txid && m.height === null);
  return { d, t, pub, dir: opts.dir, lookAt, held, goneAt: (ms) => { pool = []; return lookAt(ms); }, backAt: (ms) => { pool = all; return lookAt(ms); } };
}
const refused = (why) => ({ sendrawtransaction: () => { throw new Error(`bitcoind refused sendrawtransaction: ${why}`); } });

test('kanban #6108: a posting that left the mempool is offered to the node again, and while the node takes it the day is posted', async () => {
  const s = await seenThenGone();
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.ok(s.t.sent.length >= 1 && s.t.sent.every((x) => x === toHex(s.pub.raw)), 'its own bytes: ' + s.t.sent.length);
});

for (const why of ['bad-txns-inputs-missingorspent', 'Missing inputs', 'txn-mempool-conflict', 'insufficient fee, rejecting replacement 00; new feerate 0.00001 BTC/kvB <= old feerate 0.00002 BTC/kvB'])
  test(`kanban #6108: a posting that left and can no longer confirm (${why.slice(0, 40)}): the day is posted again`, async () => {
    const s = await seenThenGone({ rpc: refused(why) });
    assert.equal(await s.goneAt(T0 + 2 * H), 0, 'rank 1 waits its step from the moment it is given up');
    assert.equal(await s.lookAt(T0 + 2 * H + 3 * MIN), 1);
  });

for (const [name, rpc] of [['a fee too low', refused('mempool min fee not met, 100 < 200')], ['the node already holds its outputs', refused('Transaction outputs already in utxo set')],
  ['no answer', { sendrawtransaction: () => { throw new Error('bitcoind did not answer: ECONNRESET'); } }]])
  test(`kanban #6108: a posting that left and is not taken back for ${name}: the day is still not posted again`, async () => {
    const s = await seenThenGone({ rpc });
    assert.equal(await s.goneAt(T0 + 2 * H), 0);
    assert.equal(await s.lookAt(T0 + 2 * H + MIN), 0);
    assert.ok(s.t.sent.length >= 1, 'it was offered');
  });

test('kanban #6108: a posting that confirmed after this pass read the chain (an unspent output of it, not in the mempool) is not posted again and not sent', async () => {
  const asked = [];
  const change = [{ value: 100000, script: fromHex(`0014${'11'.repeat(20)}`) }];
  const s = await seenThenGone({ change, rpc: { gettxout: (p) => { asked.push(p); return { bestblock: '00'.repeat(32), confirmations: 1, value: 0.001 }; }, sendrawtransaction: () => { throw new Error('bitcoind refused sendrawtransaction: bad-txns-inputs-missingorspent'); } } });
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.equal(await s.lookAt(T0 + 2 * H + MIN), 0);
  assert.deepEqual(asked[0], [s.pub.txid, 2, false], 'the first output that is no OP_RETURN, the mempool left out');
  assert.equal(s.t.sent.length, 0);
});

test('kanban #6108: held for 2 h after it left, then the day is posted again, before 12:00Z', async () => {
  const s = await seenThenGone();
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.equal(await s.lookAt(T0 + 4 * H - MIN), 0, 'still held');
  assert.equal(await s.lookAt(T0 + 4 * H + MIN), 0, 'the hold is over: rank 1 waits its step');
  assert.equal(await s.lookAt(T0 + 4 * H + 4 * MIN), 1);
});

test('kanban #6108: no hold past 10:00Z of the posting day, so a rank still posts before 12:00Z', async () => {
  const s = await seenThenGone();
  assert.equal(await s.goneAt(T0 + 9 * H + 30 * MIN), 0);
  assert.equal(await s.lookAt(T0 + 10 * H - MIN), 0, 'still held');
  assert.equal(await s.lookAt(T0 + 10 * H + MIN), 0, 'rank 1 waits its step');
  assert.equal(await s.lookAt(T0 + 10 * H + 4 * MIN), 1);
});

test('kanban #6108: a stranger\'s marker held after it left does not stop the day\'s posting', async () => {
  const s = await seenThenGone({ creator: new Uint8Array(32).fill(0x99) });
  assert.equal(await s.goneAt(T0 + 2 * H), 1);
});

test('kanban #6108: an emergency grid of the day that left the mempool is still read as on its way, by every reader of the mempool\'s markers', async () => {
  const s = await seenThenGone({ item: `${ITEM}-emergency` });
  await s.goneAt(T0 + 30 * MIN);
  assert.ok(s.d.state().markers.some((m) => m.txid === s.pub.txid && m.emergency && m.height === null), JSON.stringify(s.d.state().markers));
});

// HOW LONG A POSTING IS HELD (kanban #6108)
test('kanban #6108: taken back and dropped again: the hold ends after 2 h out of the mempool in all, over its returns', async () => {
  const s = await seenThenGone();
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.equal(await s.backAt(T0 + 3 * H), 0);
  assert.equal(await s.goneAt(T0 + 5 * H), 0, '1 h out so far');
  assert.equal(await s.lookAt(T0 + 6 * H - MIN), 0, 'still held');
  assert.ok(s.held());
  assert.equal(await s.lookAt(T0 + 6 * H + MIN), 0, 'the hold is over: rank 1 waits its step');
  assert.equal(s.held(), false, '2 h out in all');
  assert.equal(await s.lookAt(T0 + 6 * H + 4 * MIN), 1);
});

test('kanban #6108: a marker of a far day first in the transaction: the day\'s own 10:00Z limit holds', async () => {
  const s = await seenThenGone({ markers: [dutyMarkerOutput(DAY + 5, ITEM), dutyMarkerOutput(DAY, ITEM)] });
  assert.equal(await s.goneAt(T0 + 9 * H + 30 * MIN), 0);
  assert.equal(await s.lookAt(T0 + 10 * H + MIN), 0, 'rank 1 waits its step');
  assert.equal(await s.lookAt(T0 + 10 * H + 4 * MIN), 1);
});

test('kanban #6108: a marker that is over, first in the transaction, does not end the hold of the day\'s marker', async () => {
  const s = await seenThenGone({ markers: [dutyMarkerOutput(DAY - 1, ITEM), dutyMarkerOutput(DAY, ITEM)] });
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.equal(await s.lookAt(T0 + 2 * H + 10 * MIN), 0, 'still held');
  assert.ok(s.held());
});

test('kanban #6108: 200 strangers\' markers leave with the honest one: it is still held', async () => {
  const s = await seenThenGone({ strangers: 200 });
  assert.equal(await s.goneAt(T0 + 2 * H), 0);
  assert.equal(await s.lookAt(T0 + 2 * H + 10 * MIN), 0);
});

test('kanban #6108: an own posting judged dead is neither held nor offered to the node again', async () => {
  const s = await seenThenGone();
  writeFileSync(join(s.dir, `${ITEM}-${DAY}-dead1.json`), JSON.stringify({ slot: DAY, txid: s.pub.txid, series: [], lines: [], verdict: { state: 'dead', stage: 'census', why: 'its census block left the chain' } }) + '\n');
  await s.goneAt(T0 + 2 * H);
  await s.lookAt(T0 + 2 * H + MIN);
  assert.deepEqual(s.t.sent, []);
  assert.equal(s.held(), false);
});

test('kanban #6108: an emergency grid\'s marker that leaves at 11:00Z is held past 10:00Z and is back at 11:40Z: one posting', async () => {
  const s = await seenThenGone({ item: `${ITEM}-emergency`, at: T0 + 10 * H + 30 * MIN });
  const posted = (await s.goneAt(T0 + 11 * H));
  assert.ok(s.held(), 'read as on its way');
  assert.equal(await s.lookAt(T0 + 11 * H + 20 * MIN), posted);
  assert.ok(s.held());
  await s.backAt(T0 + 11 * H + 40 * MIN);
  assert.ok(s.held());
  assert.equal(s.t.sent.length > 0, true, 'offered to the node again while it was out');
});

test('kanban #6108: a late grid\'s marker that never comes back is held 2 h, past 10:00Z too, and no longer', async () => {
  const s = await seenThenGone({ item: `${ITEM}-late`, at: T0 + 10 * H + 30 * MIN });
  await s.goneAt(T0 + 11 * H);
  assert.ok(s.held());
  await s.lookAt(T0 + 13 * H - MIN);
  assert.ok(s.held(), 'still held');
  await s.lookAt(T0 + 13 * H + MIN);
  assert.equal(s.held(), false);
});

// MANY NODES, ONE MEMPOOL (kanban #6108): each node looks once a minute, their passes 20 s apart. `ranks` are the nodes' places in the duty order
const rid = (raw) => toHex(Uint8Array.from(parseTransaction(raw).txid).reverse());
const prevOf = (raw) => parseTransaction(raw).inputs.map((i) => toHex(Uint8Array.from(i.previousTxid).reverse()));
const refuse = (why) => { throw new Error(`bitcoind refused sendrawtransaction: ${why}`); };
const change = { value: 100000, script: fromHex(`0014${'11'.repeat(20)}`) };
const spendOf = (from, outputs) => { const raw = fromHex(serializeUnsigned([{ txid: from, vout: 0 }], outputs.map(outBytes), null)); return { raw, txid: rid(raw) }; };
// `send(raw, net)` is the node's answer to a transaction offered again; `tip` moved: a block came after the pass read the chain
function net(ranks, { send = () => refuse('mempool min fee not met, 100 < 200') } = {}) {
  const n = { pool: new Map(), by: new Map(), posts: [], sent: [], tip: null };
  // creatorOf is asked by series id: the 32 bytes at the end of the publication output
  n.put = (tx, creator = null) => { n.pool.set(tx.txid, tx.raw); if (creator) for (const o of parseTransaction(tx.raw).outputs) if (o.script.length > 30) n.by.set(toHex(o.script).slice(-64), toHex(creator)); return tx; };
  // the day's posting by `rank`, its input the output of `from` (else of a confirmed transaction)
  n.first = (rank = 0, from = null) => {
    const outs = [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(++nonce)), change];
    return n.put(from ? spendOf(from, outs) : txOf(outs), ORDER[rank]);
  };
  const ancestorsOf = (txid, out = new Map()) => { for (const p of prevOf(n.pool.get(txid))) if (n.pool.has(p) && !out.has(p)) { ancestorsOf(p, out); out.set(p, { ancestorcount: 1 + ancestorsOf(p).size }); } return out; };
  const nodes = ranks.map((r) => {
    let ms = T0;
    const { opts, did } = world({ nowMs: T0 + 12 * H, dir: mkdtempSync(join(tmpdir(), 'duty-6108-net-')), inBlocks: [], blockHash: {} });
    const inner = opts.chainCall, open = opts.openGrid;
    Object.assign(opts, { local: new Set([toHex(ORDER[r])]), now: () => ms, creatorOf: async (id) => n.by.get(id) ?? null,
      chainCall: async (m, p) => {
        if (m === 'getrawmempool') return [...n.pool.keys()];
        if (m === 'getbestblockhash' && n.tip) return n.tip;
        if (m === 'getmempoolancestors') return Object.fromEntries(ancestorsOf(p[0]));
        if (m === 'getrawtransaction') { if (n.pool.has(p[0])) return toHex(n.pool.get(p[0])); throw new Error('bitcoind refused getrawtransaction: No such mempool transaction'); }
        if (m === 'sendrawtransaction') { const raw = fromHex(p[0]); n.sent.push(rid(raw)); send(raw, n); n.pool.set(rid(raw), raw); return rid(raw); }
        return inner(m, p);
      },
      openGrid: async (kind, o2) => {
        await open(kind, o2);
        const t = n.put(txOf([o2.extraOutputs[0], seriesPublicationOutput(new Uint8Array(32).fill(++nonce))]), ORDER[r]);
        n.posts.push({ rank: r, atMs: ms });
        return { ok: true, txid: t.txid, series: ['cd'.repeat(32)], lines: ['line'], rounds: 1 };
      } });
    const d = createDayDuty(opts);
    return { look: async (at) => { ms = at; await d.look(); }, did };
  });
  n.at = async (ms) => { for (const [i, d] of nodes.entries()) await d.look(ms + i * 20000); };
  n.run = async (from, to) => { for (let t = from; t <= to; t += MIN) await n.at(t); };
  n.who = () => n.posts.map((x) => x.rank);
  return n;
}

// lost for good at `lost`: seen until the minute before, held 2 h (never past 10:00Z), then given up
for (const [name, lost, over] of [['00:30Z', 30 * MIN, 2.5 * H], ['07:00Z', 7 * H, 9 * H], ['09:30Z', 9.5 * H, 10 * H]])
  test(`kanban #6108: a posting lost for good at ${name}: when the hold ends rank 1 posts one step later, and the others see it and do not`, async () => {
    const n = net([1, 2, 3, 4]);
    const f = n.first();
    await n.at(T0 + 20 * MIN);
    await n.at(T0 + lost - MIN);
    n.pool.delete(f.txid);
    await n.run(T0 + lost, T0 + over + 20 * MIN);
    assert.deepEqual(n.who(), [1], JSON.stringify(n.posts));
    const after = n.posts[0].atMs - (T0 + over);
    assert.ok(after >= 3 * MIN && after <= 5 * MIN, `one step after the hold ended: ${after / MIN} min`);
  });

test('kanban #6108: rank 1 is down: rank 2 posts one step later than rank 1 would, alone', async () => {
  const n = net([2, 3, 4]);
  const f = n.first();
  await n.at(T0 + 20 * MIN);
  n.pool.delete(f.txid);
  await n.run(T0 + 30 * MIN, T0 + 3 * H);
  assert.deepEqual(n.who(), [2], JSON.stringify(n.posts));
  const after = n.posts[0].atMs - (T0 + 2.5 * H);
  assert.ok(after >= 6 * MIN && after <= 8 * MIN, `${after / MIN} min`);
});

test('kanban #6108: rank 0 is back when another rank\'s posting is given up: it posts at once', async () => {
  const n = net([0, 2]);
  const f = n.first(1);
  await n.at(T0 + 65 * MIN);
  n.pool.delete(f.txid);
  await n.at(T0 + 66 * MIN);
  await n.at(T0 + 66 * MIN + 2 * H - MIN);
  assert.deepEqual(n.who(), [], 'held');
  await n.at(T0 + 66 * MIN + 2 * H);
  assert.deepEqual(n.who(), [0], 'in the pass that gives it up');
  await n.run(T0 + 67 * MIN + 2 * H, T0 + 90 * MIN + 2 * H);
  assert.deepEqual(n.who(), [0]);
});

// THE PARENTS OF A POSTING (kanban #6108): a posting built on unconfirmed change leaves the mempool with its parent. A node takes a transaction
// whose inputs it has; `gone` are outputs spent by another transaction
const takes = (roots, gone = new Set()) => (raw, n) => { for (const p of prevOf(raw)) if (gone.has(p) || !(n.pool.has(p) || roots.has(p))) refuse('bad-txns-inputs-missingorspent'); };
const chainOfParents = (length) => {
  const root = txOf([change]);
  const txs = [spendOf(root.txid, [change])];
  while (txs.length < length) txs.push(spendOf(txs[txs.length - 1].txid, [change]));
  return { root: root.txid, txs };
};

for (const length of [1, 2])
  test(`kanban #6108: a posting that left with ${length} unconfirmed parent(s): they are sent first, then the posting, and nothing is posted again`, async () => {
    const { root, txs } = chainOfParents(length);
    const n = net([1], { send: takes(new Set([root])) });
    for (const t of txs) n.put(t);
    const f = n.first(0, txs[txs.length - 1].txid);
    await n.at(T0 + 20 * MIN);
    n.pool.clear();
    await n.at(T0 + 2 * H);
    assert.deepEqual(n.sent.slice(0, length + 1), [...txs.map((t) => t.txid), f.txid]);
    await n.at(T0 + 2 * H + 5 * MIN);
    assert.deepEqual(n.who(), []);
  });

test('kanban #6108: the parent left and its input was spent by another transaction: the posting is let go, the day is posted again', async () => {
  const { root, txs } = chainOfParents(1);
  const n = net([1], { send: takes(new Set([root]), new Set([root])) });
  n.put(txs[0]);
  n.first(0, txs[0].txid);
  await n.at(T0 + 20 * MIN);
  n.pool.clear();
  await n.at(T0 + 2 * H);
  await n.at(T0 + 2 * H + 3 * MIN);
  assert.deepEqual(n.who(), [1]);
});

test('kanban #6108: a parent refused for its fee: the posting is held by time, the missing input says nothing', async () => {
  const { root, txs } = chainOfParents(1);
  const n = net([1], { send: (raw, w) => (rid(raw) === txs[0].txid ? refuse('mempool min fee not met, 100 < 200') : takes(new Set([root]))(raw, w)) });
  n.put(txs[0]);
  n.first(0, txs[0].txid);
  await n.at(T0 + 20 * MIN);
  n.pool.clear();
  await n.at(T0 + 2 * H);
  await n.at(T0 + 2 * H + 5 * MIN);
  assert.deepEqual(n.who(), []);
});

test('kanban #6108: confirmed after this pass read the chain, its change spent in the same block: the tip moved, nothing is decided', async () => {
  const n = net([1], { send: () => refuse('bad-txns-inputs-missingorspent') });
  const f = n.first();
  await n.at(T0 + 20 * MIN);
  n.pool.delete(f.txid);
  n.tip = 'ff'.repeat(32);
  await n.at(T0 + 2 * H);
  await n.at(T0 + 2 * H + 5 * MIN);
  assert.deepEqual(n.who(), []);
});

// ONE NODE, AND EVERY ANSWER OF ITS BITCOIND IN THE TEST'S HAND (kanban #6108): the duty at `rank`, the day's postings by `creatorRank`; a series
// that starts 0909 is a stranger's
function seat(rank, creatorRank = 0) {
  const n = { ms: T0, pool: new Map(), txout: () => null, send: () => refuse('mempool min fee not met'), anc: () => ({}), parents: new Map(), calls: {}, tip: null };
  const { opts, did } = world({ nowMs: T0 + 12 * H, dir: mkdtempSync(join(tmpdir(), 'duty-6108-seat-')), inBlocks: [], blockHash: {} });
  const view = opts.chain.view, inner = opts.chainCall;
  Object.assign(opts, { local: new Set([toHex(ORDER[rank])]), now: () => n.ms,
    creatorOf: async (id) => (String(id).startsWith('0909') ? '99'.repeat(32) : toHex(ORDER[creatorRank])),
    chain: { ...opts.chain, view: async () => { const v = await view(); return { ...v, blocks: v.blocks.filter((x) => x.t <= n.ms) }; } },
    chainCall: async (m, p) => {
      n.calls[m] = (n.calls[m] || 0) + 1;
      if (m === 'getrawmempool') return [...n.pool.keys()];
      if (m === 'getrawtransaction') { const r = n.pool.get(p[0]) || n.parents.get(p[0]); if (r) return toHex(r); throw new Error('bitcoind refused getrawtransaction: none'); }
      if (m === 'gettxout') return n.txout(p[0], p);
      if (m === 'getmempoolancestors') return n.anc(p[0]);
      if (m === 'sendrawtransaction') return n.send(fromHex(p[0]));
      if (m === 'getbestblockhash') { if (n.tip) return n.tip; const v = await opts.chain.view(); return toHex(Uint8Array.from(sha256(sha256(v.blocks.at(-1).header))).reverse()); }
      return inner(m, p);
    } });
  const d = createDayDuty(opts);
  n.look = async (ms) => { n.ms = ms; n.calls = {}; await d.look(); return did.published.length; };
  return n;
}
const day = (fill, extra = []) => txOf([dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(fill)), change, ...extra]);
const pay = (i) => ({ value: i + 1, script: fromHex('0014' + '22'.repeat(20)) });
// the day's posting seen at 00:20Z, out of the mempool from the next look on
async function held(n) { const p = day(7); n.pool.set(p.txid, p.raw); assert.equal(await n.look(T0 + 20 * MIN), 0); n.pool.clear(); return p; }

for (const [name, late] of [['09:30Z', 9.5 * H], ['10:30Z, past the end of its hold', 10.5 * H]]) {
  test(`kanban #6108: confirmed after the pass read the chain, ${name}: rank 0, back again, does not post a second grid`, async () => {
    const n = seat(0, 1), p = day(7); n.pool.set(p.txid, p.raw);
    assert.equal(await n.look(T0 + 65 * MIN), 0); assert.equal(await n.look(T0 + late - MIN), 0);
    n.pool.clear(); n.txout = (t) => (t === p.txid ? { confirmations: 1 } : null);
    assert.equal(await n.look(T0 + late), 0);
    assert.ok(n.calls.gettxout >= 1, 'the node was asked about it');
  });
}
test('kanban #6108: confirmed after the pass read the chain, with 2 h of earlier absences: it is not given up', async () => {
  const n = seat(0, 1), p = day(7); n.pool.set(p.txid, p.raw);
  await n.look(T0 + 65 * MIN); n.pool.clear(); await n.look(T0 + 2 * H); await n.look(T0 + 4 * H - MIN); n.pool.set(p.txid, p.raw);
  assert.equal(await n.look(T0 + 4 * H + MIN - 30000), 0);
  assert.equal(await n.look(T0 + 5 * H), 0); n.pool.clear(); n.txout = () => ({ confirmations: 1 });
  assert.equal(await n.look(T0 + 6 * H), 0);
});
for (const [name, mute] of [['does not answer about its outputs', (n) => { n.txout = () => { throw new Error('timeout'); }; }],
  ['has a block since the pass read the chain (its change spent in it)', (n) => { n.tip = 'ff'.repeat(32); }]]) {
  test(`kanban #6108: past the end of its hold, while the node ${name}: held on, an hour past that end at most`, async () => {
    const n = seat(1); await held(n); mute(n);
    assert.equal(await n.look(T0 + 10 * H + 10 * MIN), 0); assert.equal(await n.look(T0 + 10 * H + 30 * MIN), 0); assert.equal(await n.look(T0 + 10 * H + 59 * MIN), 0);
    await n.look(T0 + 11 * H + MIN);
    assert.equal(await n.look(T0 + 11 * H + 10 * MIN), 1, 'given up an hour past the end: the day is posted');
  });
}

// every minute from `from` to `to` (ms into the day); -> the postings made
async function every(n, from, to) { let got = 0; for (let t = from; t <= to; t += MIN) got = await n.look(T0 + t); return got; }
test('kanban #6108: the last posting of the day leaves at 11:55Z: rank 2 still posts before 12:00Z, its step fitted into the time left', async () => {
  const n = seat(2), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 11 * H + 54 * MIN); n.pool.clear();
  assert.equal(await every(n, 11 * H + 55 * MIN, 11 * H + 56 * MIN), 0, 'still after the ranks before it');
  assert.equal(await every(n, 11 * H + 57 * MIN, 12 * H + 10 * MIN), 1);
});
test('kanban #6108: the last posting of the day leaves at 11:50Z: rank 4, the last of the order, still posts before 12:00Z', async () => {
  const n = seat(4), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 11 * H + 49 * MIN); n.pool.clear();
  assert.equal(await every(n, 11 * H + 50 * MIN, 11 * H + 53 * MIN), 0, 'still after the ranks before it');
  assert.equal(await every(n, 11 * H + 54 * MIN, 12 * H - MIN), 1);
});
test('kanban #6108: from 10:00Z the posting is back for one look in 8 min: its first moment stays, rank 3 posts before 12:00Z', async () => {
  const n = seat(3), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 9 * H + 54 * MIN);
  let got = 0;
  for (let t = 10 * H, i = 1; t < 12 * H; t += MIN, i++) { if (i % 8 === 0) n.pool.set(p.txid, p.raw); else n.pool.clear(); got = await n.look(T0 + t); }
  assert.equal(got, 1);
});
test('kanban #6108: another posting given up starts the wait anew', async () => {
  const n = seat(2); await held(n);
  assert.equal(await n.look(T0 + 2 * H + 22 * MIN), 0, 'given up, rank 2 waits its step');
  const q = day(8); n.pool.set(q.txid, q.raw); assert.equal(await n.look(T0 + 2 * H + 23 * MIN), 0); n.pool.clear();
  assert.equal(await n.look(T0 + 2 * H + 24 * MIN), 0); assert.equal(await n.look(T0 + 4 * H + 25 * MIN), 0, 'the second one is given up: its own step');
  assert.equal(await every(n, 4 * H + 26 * MIN, 4 * H + 35 * MIN), 1);
});

// WHAT THE HOLD COSTS THE NODE (kanban #6108): markers are anybody's to write
const parentsOf = (n) => {
  n.parents = new Map(Array.from({ length: 24 }, (_, i) => txOf([pay(i)])).map((x) => [x.txid, x.raw]));
  n.anc = () => Object.fromEntries([...n.parents.keys()].map((t, i) => [t, { ancestorcount: i + 1 }]));
};
test('kanban #6108: the parents of a stranger\'s marker are not read', async () => {
  const n = seat(1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 21 * MIN);
  parentsOf(n);
  for (let i = 0; i < 40; i++) { const c = day(9, [pay(i)]); n.pool.set(c.txid, c.raw); }
  await n.look(T0 + 22 * MIN);
  assert.equal(n.calls.getrawtransaction, 40, 'they are read');
  assert.equal(n.calls.getmempoolancestors || 0, 0);
});
test('kanban #6108: parents that 40 counting postings share are each read once', async () => {
  const n = seat(1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 21 * MIN);
  parentsOf(n);
  for (let i = 0; i < 40; i++) { const c = day(7, [pay(i)]); n.pool.set(c.txid, c.raw); }
  await n.look(T0 + 22 * MIN);
  assert.equal(n.calls.getmempoolancestors, 40, 'their ancestors are asked');
  assert.equal(n.calls.getrawtransaction, 40 + 24, 'each transaction once');
});
test('kanban #6108: 200 held postings: at most 20 are offered to the node in one pass, and all of them within 10', async () => {
  const n = seat(1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN);
  for (let i = 0; i < 199; i++) { const c = day(7, [pay(i)]); n.pool.set(c.txid, c.raw); }
  await n.look(T0 + 21 * MIN); n.pool.clear();
  const sent = new Set();
  n.send = (raw) => { sent.add(rid(raw)); refuse('mempool min fee not met'); };
  for (let i = 0; i < 10; i++) { await n.look(T0 + (22 + i) * MIN); assert.equal(n.calls.sendrawtransaction, 20, `pass ${i}`); }
  assert.equal(sent.size, 200);
  assert.ok(sent.has(p.txid));
});

test('kanban #6108: the clock set back 3 h while it is out: the absence is not counted below nothing, the hold still ends after 2 h', async () => {
  const n = seat(1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); await n.look(T0 + 5 * H); n.pool.clear(); await n.look(T0 + 5 * H + MIN);
  let got = 0; for (let t = 2 * H; t < 4.5 * H; t += 5 * MIN) got = await n.look(T0 + t);
  assert.equal(got, 1);
});
test('kanban #6108: back again after the clock was set back: the absence adds nothing below zero to the sum', async () => {
  const n = seat(1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 5 * H); n.pool.clear(); await n.look(T0 + 5 * H + MIN);
  n.pool.set(p.txid, p.raw); await n.look(T0 + 2 * H); n.pool.clear();   // back, on a clock 3 h behind
  let got = 0; for (let t = 2 * H + 5 * MIN; t < 4.5 * H; t += 5 * MIN) got = await n.look(T0 + t);
  assert.equal(got, 1);
});
for (const [name, mute] of [['its change is spent in the mempool or in that block, the tip moved', (n) => { n.tip = 'ff'.repeat(32); }],
  ['one gettxout without an answer', (n) => { n.txout = () => { throw new Error('timeout'); }; }]])
  for (const h of [9.5, 10.5, 11.5]) test(`kanban #6108: ${h} h: leaves the mempool by confirming after the chain was read, ${name}: rank 0 posts no second grid`, async () => {
    const n = seat(0, 1), p = day(7); n.pool.set(p.txid, p.raw);
    await n.look(T0 + 65 * MIN); await n.look(T0 + h * H - MIN);
    n.pool.clear(); mute(n);
    assert.equal(await n.look(T0 + h * H), 0);
  });
for (const back of [2, 30]) test(`kanban #6108: given up, back for ${back} min, gone again: ranks 1, 2, 3 are not due in the same look`, async () => {
  const at = [];
  for (const r of [1, 2, 3]) {
    const n = seat(r), p = day(7); await (async () => { n.pool.set(p.txid, p.raw); await n.look(T0 + 20 * MIN); n.pool.clear(); })();
    let first = null;
    const go = async (from, to) => { for (let t = from; t <= to; t += MIN) if (await n.look(T0 + t) && first === null) first = t / MIN; };
    await go(21 * MIN, 141 * MIN);           // given up at 141 min
    n.pool.set(p.txid, p.raw); await go(142 * MIN, (141 + back) * MIN);
    n.pool.clear(); await go((142 + back) * MIN, (170 + back) * MIN);
    at.push(first);
  }
  assert.equal(new Set(at).size, 3, JSON.stringify(at));
});
test('kanban #6108: the order is not read in the pass that gives it up: rank 3 still waits its step', async () => {
  const p = day(7); let ms = T0, short = false, pool = new Map([[p.txid, p.raw]]);
  const { opts, did } = world({ nowMs: T0 + 12 * H, dir: mkdtempSync(join(tmpdir(), 'crit-')), inBlocks: [], blockHash: {} });
  const view = opts.chain.view, inner = opts.chainCall;
  Object.assign(opts, { local: new Set([toHex(ORDER[3])]), now: () => ms,
    chain: { ...opts.chain, view: async () => { const v = await view(); const b = v.blocks.filter((x) => x.t <= ms); const cut = short ? b.length - 20 : 0; return { blocks: b.slice(cut), firstHeight: v.firstHeight + cut }; } },
    chainCall: async (m, a) => { if (m === 'getrawmempool') return [...pool.keys()]; if (m === 'getrawtransaction') return toHex(pool.get(a[0]));
      if (m === 'getbestblockhash') { const v = await opts.chain.view(); return toHex(Uint8Array.from(sha256(sha256(v.blocks.at(-1).header))).reverse()); }
      if (m === 'sendrawtransaction') refuse('mempool min fee not met'); return inner(m, a); } });
  const d = createDayDuty(opts), look = async (t) => { ms = T0 + t; await d.look(); return did.published.length; };
  await look(20 * MIN); pool = new Map(); await look(21 * MIN); await look(140 * MIN);
  short = true; assert.equal(await look(141 * MIN), 0); short = false;
  assert.equal(await look(142 * MIN), 0, 'one minute after it was given up');
});
const UTXO = { bestblock: '00'.repeat(32), confirmations: 1, value: 0.001 };
for (const h of [10.01, 10.5, 11.5]) test(`kanban #6108: ${h} h: confirmed after the chain was read, its change spent in the mempool: no second grid`, async () => {
  const n = seat(0, 1), p = day(7); n.pool.set(p.txid, p.raw);
  await n.look(T0 + 65 * MIN); await n.look(T0 + h * H - MIN); n.pool.clear();
  n.txout = (id, q) => (q[2] === false ? UTXO : null);
  assert.equal(await n.look(T0 + h * H), 0);
});
test('kanban #6108: back in the mempool between getrawmempool and gettxout, in the pass its hold ends: no second grid', async () => {
  const n = seat(0, 1), p = day(7); n.pool.set(p.txid, p.raw);
  await n.look(T0 + 65 * MIN); n.pool.clear(); await n.look(T0 + 9.9 * H);
  n.txout = (id, q) => { n.pool.set(p.txid, p.raw); return q[2] === false ? null : { ...UTXO, confirmations: 0 }; };
  assert.equal(await n.look(T0 + 10 * H), 0);
  assert.equal(await n.look(T0 + 10 * H + MIN), 0);
});
for (const r of [1, 3]) test(`kanban #6108: rank ${r}: given up while the clock is 3 h ahead, set back, back for 2 h, gone: it still posts before 12:00Z`, async () => {
  const n = seat(r, r ? 0 : 1), p = day(7); n.pool.set(p.txid, p.raw); await n.look(T0 + 65 * MIN);
  await n.look(T0 + 10.9 * H);              // clock ahead
  n.pool.clear(); n.pool.set(p.txid, p.raw); await n.look(T0 + 11 * H - MIN);
  n.pool.clear(); await n.look(T0 + 11 * H);   // given up
  n.pool.set(p.txid, p.raw);
  let t = 8 * H; for (; t <= 10 * H; t += MIN) await n.look(T0 + t);
  n.pool.clear(); let got = 0; for (; t < 12 * H && !got; t += MIN) got = await n.look(T0 + t);
  assert.equal(got, 1);
});
