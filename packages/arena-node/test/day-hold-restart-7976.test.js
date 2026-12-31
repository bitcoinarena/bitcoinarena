// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7976: a posting that left the mempool stays held over a restart of the node. Two duties, one after the other, on one folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { dutyDrawOrder, dutyMarkerOutput, dayMarkersOf, dayStartMs } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { HELD_MAX_BYTES, heldText, readHeld } from '../src/duty-held.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const H = 3600000, MIN = 60000, DAY = 20800, T0 = dayStartMs(DAY);
const ENTRIES = [1, 2, 3, 4, 5].map((n, i) => ({ pubkey: new Uint8Array(32).fill(n), txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), ITEM = 'nextblock-day', HELD = `held-${ITEM}.json`;
const CLOCK = guard.dayClockOf(NETWORK_ID_TESTNET4, 86400000).clock;
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
const txidOf = (raw) => toHex(Uint8Array.from(parseTransaction(raw).txid).reverse());
const bytes = (o) => Buffer.concat([Buffer.alloc(8), Buffer.from([o.script.length]), Buffer.from(o.script)]);
const POSTING = fromHex(serializeUnsigned([{ txid: '11'.repeat(32), vout: 0 }], [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(7))].map(bytes), null));
const PUB = txidOf(POSTING);
// the same with a change output: the node is then asked whether that output is unspent
const CHANGED = fromHex(serializeUnsigned([{ txid: '11'.repeat(32), vout: 0 }], [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(7)), { script: Uint8Array.from([0, 20, ...new Array(20).fill(9)]) }].map(bytes), null));

/** The node of `rank` (1 unless said): rank 0's posting of the day is in its mempool. `restart()` is a new duty on the same folder, `at(ms)` one pass. */
function node(rank = 1, posting = POSTING, more = {}) {
  const pub = txidOf(posting);
  const n = { ms: T0 + 20 * MIN, pool: [pub], posted: 0, firstPostAt: null, said: [], sent: [], lines: true, dir: mkdtempSync(join(tmpdir(), 'duty-7976-')) };
  const blocks = n.blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= T0 + 11 * H; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [] });
  const tip = 1000 + blocks.length - 1;
  const opts = {
    game: 'nextblock', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[rank])]), dir: n.dir, clock: CLOCK, emergencyOn: false,
    chain: { view: async () => ({ blocks, firstHeight: 1000 }), censusEntriesAt: async () => (n.noCensus ? null : ENTRIES), seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return n.pool;
      if (m === 'getrawtransaction' && p[0] === pub) return toHex(posting);
      if (m === 'getrawtransaction' && n.more?.has(p[0])) return n.more.get(p[0]);
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      if (m === 'getbestblockhash') return toHex(Uint8Array.from(sha256(sha256(blocks[blocks.length - 1].header))).reverse());
      if (m === 'getrawtransaction' && n.parents?.has(p[0])) return n.parents.get(p[0]);
      if (m === 'getmempoolancestors') return n.anc?.has(p[0]) ? { [n.anc.get(p[0])]: { ancestorcount: 1 } } : {};
      if (m === 'gettxout') { if (n.txoutFails > 0) { n.txoutFails--; throw new Error('no answer'); } return null; }
      if (m === 'sendrawtransaction') { if (n.minFee && !(n.spent && txidOf(fromHex(p[0])) !== pub)) throw new Error('bitcoind refused sendrawtransaction: mempool min fee not met'); if (n.more?.has(txidOf(fromHex(p[0]))) || n.parents?.has(txidOf(fromHex(p[0])))) throw new Error('bitcoind refused sendrawtransaction: bad-txns-inputs-missingorspent'); n.sent.push(txidOf(fromHex(p[0]))); return n.sent.at(-1); }
      throw new Error(`no ${m}`);
    },
    walletRpc: async () => ({ confirmations: 0 }),
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 86400000, version: 2, id: GID, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }),
    openGrid: async () => { n.posted++; n.firstPostAt ??= n.ms; return { ok: true, txid: 'e'.repeat(64), series: ['cd'.repeat(32)], lines: ['line'], rounds: 1 }; },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => ['33'.repeat(32)],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 2, dev: DEV }]]), devOf: { nextblock: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => n.ms, say: (l) => n.said.push(l),
    creatorOf: async () => (n.lines ? toHex(ORDER[0]) : null),
    ...more,
  };
  let d;
  n.restart = () => { d = createDayDuty(opts); };
  n.at = async (ms) => { n.ms = ms; await d.look(); return n.posted; };
  // a pass every 5 minutes; -> the postings of this node by then
  n.run = async (from, to) => { for (let t = from; t <= to; t += 5 * MIN) await n.at(T0 + t); return n.posted; };
  n.held = () => d.state().markers.some((m) => m.txid === pub && m.height === null);
  n.marks = () => d.state().markers;
  n.restart();
  return n;
}
/** Out of the mempool at 00:30Z, a pass every 5 minutes up to 09:00Z, restarted before each of `restarts`. -> when this node first posted */
async function firstPost(restarts = []) {
  const n = node();
  await n.at(T0 + 20 * MIN);
  n.pool = [];
  for (let t = 30 * MIN; t <= 9 * H; t += 5 * MIN) { if (restarts.includes(t)) n.restart(); await n.at(T0 + t); }
  return (n.firstPostAt - T0) / MIN;
}

test('7976 the day\'s posting left the mempool, then a restart: the next rank does not post, and does after the 2 h', async () => {
  const n = node();
  assert.equal(await n.at(T0 + 20 * MIN), 0);
  n.pool = [];
  assert.equal(await n.at(T0 + 30 * MIN), 0, 'held without a restart');
  n.restart();
  n.lines = false;   // the posting left before this node holds its series' line again: what it read of it is kept
  n.sent.length = 0;
  assert.equal(await n.at(T0 + 40 * MIN), 0, 'not posted a second time after the start');
  assert.ok(n.held(), 'its marker is read as the mempool\'s');
  assert.ok(n.sent.length && n.sent.every((x) => x === PUB), 'offered to the node again');
  assert.equal(await n.run(45 * MIN, 2 * H + 25 * MIN), 0, 'not before 2 h out of the mempool');
  assert.equal(await n.run(2 * H + 30 * MIN, 6 * H), 1, 'after them it is posted');
});

test('7976 the posting left while the node was down: held from the time the file was written', async () => {
  const n = node();
  assert.equal(await n.at(T0 + 20 * MIN), 0);
  n.pool = [];
  n.restart();
  assert.equal(await n.at(T0 + 80 * MIN), 0);
  assert.ok(n.held());
  assert.equal(await n.run(85 * MIN, 2 * H + 15 * MIN), 0, 'not before 2 h from 00:20Z');
  assert.ok(n.held());
  await n.at(T0 + 2 * H + 20 * MIN);
  assert.equal(await n.run(2 * H + 25 * MIN, 6 * H), 1, 'after them it is posted');
});

test('7976 the posting is still in the mempool after a long stop: nothing of its hold is used up', async () => {
  const n = node();
  await n.at(T0 + 20 * MIN);
  n.restart();
  assert.equal(await n.at(T0 + 3 * H), 0);
  n.pool = [];
  assert.equal(await n.run(3 * H + 5 * MIN, 4 * H + 55 * MIN), 0, 'the whole 2 h from the moment it left');
  assert.ok(n.held());
});

test('7976 the posting comes back after the restart: one grid', async () => {
  const n = node();
  await n.at(T0 + 20 * MIN);
  n.pool = [];
  await n.at(T0 + 30 * MIN);
  n.restart();
  await n.at(T0 + 40 * MIN);
  n.pool = [PUB];
  assert.equal(await n.run(45 * MIN, 9 * H), 0);
  assert.ok(n.held());
});

test('7976 the time out of the mempool is 2 h in all over two restarts, and a restart moves no hour', async () => {
  const straight = await firstPost();
  assert.ok(straight >= 150, `posted after 2 h out: ${straight}`);
  assert.equal(await firstPost([H, 2 * H]), straight, 'two restarts while held');
  assert.equal(await firstPost([H, 2 * H + 35 * MIN]), straight, 'a restart after it was given up');
});

test('7976 a broken, foreign or false file: said once, nothing held, the duty runs', async () => {
  const written = node();
  await written.at(T0 + 20 * MIN);
  const good = JSON.parse(readFileSync(join(written.dir, HELD), 'utf8'));
  assert.equal(good.postings.length, 1);
  const other = toHex(POSTING).replace('11'.repeat(32), '12'.repeat(32));
  const cases = {
    broken: '{"item":',
    nothing: 'null',
    foreign: JSON.stringify({ ...good, item: 'rps-day' }),
    'false bytes': JSON.stringify({ ...good, postings: [{ ...good.postings[0], raw: other }] }),
    'a marker the bytes do not carry': JSON.stringify({ ...good, postings: [{ ...good.postings[0], marks: [{ slot: DAY + 1, tag: good.postings[0].marks[0].tag }] }] }),
    'false parent': JSON.stringify({ ...good, parents: { [PUB]: other }, postings: [{ ...good.postings[0], anc: { all: true, list: [PUB] } }] }),
  };
  for (const [name, text] of Object.entries(cases)) {
    const n = node();
    writeFileSync(join(n.dir, HELD), text);
    n.said.length = 0;
    n.restart();
    n.pool = [];
    assert.equal(await n.at(T0 + 3 * H), 1, `${name}: the duty runs and posts`);
    assert.ok(!n.held(), `${name}: nothing held`);
    assert.equal(n.said.filter((l) => l.dutyDay === 'held postings not read').length, 1, `${name}: said once`);
  }
});

test('7976 a file that cannot be written stops no pass', async () => {
  const n = node();
  mkdirSync(join(n.dir, `${HELD}.tmp`));
  n.restart();
  await n.at(T0 + 20 * MIN);
  n.pool = [];
  assert.equal(await n.at(T0 + 30 * MIN), 0);
  assert.ok(n.held(), 'held as without the file');
  assert.equal(await n.run(35 * MIN, 6 * H), 1);
  assert.equal(n.said.filter((l) => l.dutyDay === 'held postings not written').length, 1);
  assert.ok(!existsSync(join(n.dir, HELD)));
});

// A RESTART CHANGES NO HOUR OF A LATE RANK: rank 4, a pass a minute. With rank 1 or passes of 5 minutes a lost rank step does not show.
/** A pass a minute until this node posts; `on[minute]` runs before that minute's pass. -> the minute it posted */
async function minutes(n, from, to, on = {}) {
  for (let t = from; t <= to && n.firstPostAt === null; t += MIN) { on[t / MIN]?.(); await n.at(T0 + t); }
  return n.firstPostAt === null ? null : (n.firstPostAt - T0) / MIN;
}
const gone = async () => { const n = node(4, CHANGED); await n.at(T0 + 20 * MIN); n.pool = []; return n; };
/** `run(restart)` without the restart and with it: the same answer. -> that of the run without */
async function same(run) {
  const without = await run(false);
  assert.deepEqual(await run(true), without);
  return without;
}

test('7976 given up in a pass that read no census, then a restart: the rank step is kept', async () => {
  const at = await same(async (restart) => {
    const n = await gone(); n.noCensus = true; n.restart();
    return minutes(n, 180 * MIN, 9 * H, { 185: () => { n.noCensus = false; if (restart) n.restart(); } });
  });
  assert.ok(at > 185, `posted after the restart point: ${at}`);
});

test('7976 given up in the second mempool read of a pass, then a restart: the rank step is kept', async () => {
  const at = await same(async (restart) => {
    const n = await gone();
    return minutes(n, 30 * MIN, 9 * H, { 150: () => { n.txoutFails = 1; }, 151: () => { if (restart) n.restart(); } });
  });
  assert.ok(at > 151, `posted after the restart point: ${at}`);
});

test('7976 a broken row of the postings given up is left out and named, the good one beside it holds', async () => {
  const written = await gone(); written.noCensus = true; written.restart();
  await minutes(written, 180 * MIN, 184 * MIN);
  const good = JSON.parse(readFileSync(join(written.dir, HELD), 'utf8'));
  assert.equal(good.givenUp.length, 1, 'given up, not judged: it is in the file');
  const row = good.givenUp[0], other = toHex(CHANGED).replace('11'.repeat(32), '12'.repeat(32));
  const bad = [{ ...row, raw: other }, { ...row, marks: [{ slot: DAY + 1, tag: row.marks[0].tag }] }, { ...row, marks: [] }, { ...row, atMs: 'now' }, null];
  const run = async (givenUp) => {
    const n = node(4, CHANGED); n.pool = []; n.ms = T0 + 185 * MIN;
    writeFileSync(join(n.dir, HELD), JSON.stringify({ ...good, givenUp }));
    n.said.length = 0;   // what node() said of its own empty folder
    n.restart();
    const at = await minutes(n, 185 * MIN, 9 * H);
    return { at, said: n.said.filter((l) => l.dutyDay === 'held postings not read') };
  };
  const whole = await run([row]), mixed = await run([...bad, row]), none = await run(bad), noList = await run('x');
  assert.equal(whole.said.length, 0);
  assert.equal(mixed.at, whole.at, 'the good row holds');
  assert.deepEqual(mixed.said.map((l) => l.left), [bad.length], 'said once, with the number left out');
  assert.match(mixed.said[0].why, /given up: /);
  assert.ok(none.at < whole.at, `without the good row nothing of it is left: ${none.at} < ${whole.at}`);
  assert.equal(noList.said.length, 1);
});

test('7976 a file without the newer fields reads as before', async () => {
  const written = node();
  await written.at(T0 + 20 * MIN);
  const { postings, letGo, item } = JSON.parse(readFileSync(join(written.dir, HELD), 'utf8'));
  const n = node(); n.pool = [];
  writeFileSync(join(n.dir, HELD), JSON.stringify({ item, postings, letGo }));
  n.said.length = 0;
  n.restart();
  assert.equal(await n.at(T0 + 30 * MIN), 0);
  assert.ok(n.held());
  assert.equal(n.said.filter((l) => l.dutyDay === 'held postings not read').length, 0);
});

test('7976 200 later copies of the marker push no held posting out of the file', async () => {
  const run = await same(async (restart) => {
    const n = await gone(); await n.at(T0 + 30 * MIN);
    n.more = new Map();
    for (let i = 0; i < 200; i++) {
      const raw = serializeUnsigned([{ txid: (i + 256).toString(16).padStart(64, '5'), vout: 0 }], [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(7))].map(bytes), null);
      n.more.set(txidOf(fromHex(raw)), raw);
    }
    n.pool = [...n.more.keys()]; await n.at(T0 + 35 * MIN);
    assert.equal(JSON.parse(readFileSync(join(n.dir, HELD), 'utf8')).postings.length, 200, 'the file is full');
    if (restart) n.restart();
    for (let t = 36; t <= 58; t++) { n.pool = n.pool.slice(10); await n.at(T0 + t * MIN); }   // the copies are spent, ten a pass
    return [n.held(), await minutes(n, 59 * MIN, 9 * H)];
  });
  assert.equal(run[0], true, 'the posting is still held');
});

test('7976 given up, restart, back for one pass, gone again: not held 2 h anew', async () => {
  const at = await same(async (restart) => {
    const n = await gone();
    return minutes(n, 30 * MIN, 11 * H, { 152: () => { if (restart) n.restart(); }, 154: () => { n.pool = [txidOf(CHANGED)]; }, 155: () => { n.pool = []; } });
  });
  assert.ok(at > 155, `posted after it was back: ${at}`);
});

test('7976 the used-up time of a posting given up: no bytes, a day as in the process, at most 200', async () => {
  const n = await gone();
  const used = () => JSON.parse(readFileSync(join(n.dir, HELD), 'utf8')).used;
  await minutes(n, 30 * MIN, 152 * MIN);
  assert.deepEqual(used().map(([txid, o]) => [txid, Object.keys(o).sort()]), [[txidOf(CHANGED), ['at', 'leftAt', 'ms']]]);
  n.restart(); await n.at(T0 + 153 * MIN);
  assert.equal(used().length, 1, 'kept over a restart');
  await n.at(T0 + 28 * H);
  assert.deepEqual(used(), [], 'gone a day after it was last held');
  const many = Array.from({ length: 201 }, (_, i) => [String(i).padStart(64, '0'), { ms: 0, leftAt: i, at: i }]);
  const kept = JSON.parse(heldText(ITEM, [], [], 200, [], many)).used;
  assert.equal(kept.length, 200);
  assert.ok(!kept.some(([, o]) => o.at === 0), 'the oldest goes');
});

test('7976 a clock that was ahead does not outlive the restart: no time from the file is later than now', async () => {
  const n = node(); await n.at(T0 + 20 * H);
  n.ms = T0 + 20 * MIN; n.restart(); await n.at(T0 + 21 * MIN);   // the node starts with its clock set right
  const good = JSON.parse(readFileSync(join(n.dir, HELD), 'utf8'));
  assert.equal(good.postings[0].seen, T0 + 20 * MIN);
  const p = good.postings[0], late = n.ms + H, file = join(n.dir, 'ahead.json');
  writeFileSync(file, JSON.stringify({ item: ITEM, postings: [{ ...p, seen: late, live: late }, { ...p, seen: late, live: undefined, leftAt: late }],
    givenUp: [{ ...p, seen: late, atMs: late }], letGo: [[DAY, { atMs: late, at: late, txid: p.txid }]], used: [[p.txid, { ms: 5, leftAt: late, at: late }]] }));
  const got = readHeld(file, ITEM, (raw) => dayMarkersOf(raw).map((m) => ({ ...m, tag: m.kind === 'B' ? `B:${m.tag}` : m.tag })), n.ms);
  assert.deepEqual(got.bad, []);
  assert.deepEqual([...got.postings.flatMap((r) => [r.seen, r.leftAt]), got.givenUp[0].seen, got.givenUp[0].atMs, got.letGo[0][1].atMs, got.used[0][1].leftAt, got.used[0][1].at], Array(9).fill(n.ms));
});

// PARENTS STAND ONCE, AND THE ROWS ARE CHOSEN BEFORE THEY ARE WRITTEN OUT
const markers = (raw) => dayMarkersOf(raw).map((m) => ({ ...m, tag: m.kind === 'B' ? `B:${m.tag}` : m.tag }));
/** A parent with `witness` bytes in one input and 24 outputs (390,000: about 100 kvB). */
function parentOf(k, witness = 390000) {
  const plain = fromHex(serializeUnsigned([{ txid: (k + 900).toString(16).padStart(64, '6'), vout: 0 }], Array.from({ length: 24 }, () => ({ script: Uint8Array.from([0, 20, ...new Array(20).fill(8)]) })).map(bytes), null));
  const len = Buffer.alloc(witness < 253 ? 1 : witness < 65536 ? 3 : 5);   // the shortest way to write it
  if (len.length === 1) len[0] = witness; else { len[0] = len.length === 3 ? 0xfd : 0xfe; len.writeUIntLE(witness, 1, len.length - 1); }
  const raw = Uint8Array.from(Buffer.concat([plain.subarray(0, 4), Buffer.from([0, 1]), plain.subarray(4, plain.length - 4), Buffer.from([1]), len, Buffer.alloc(witness, 0xaa), plain.subarray(plain.length - 4)]));
  return { txid: txidOf(raw), raw };
}
/** A later copy of the day's markers on output `vout` of `parent`. */
function copyOn(parent, vout) {
  const raw = fromHex(serializeUnsigned([{ txid: parent.txid, vout }], [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(7))].map(bytes), null));
  return { txid: txidOf(raw), raw };
}
const heldRow = (tx, seen, more = {}) => ({ txid: tx.txid, raw: tx.raw, anc: null, seen, ms: 0, asked: 0, live: seen,
  marks: markers(tx.raw).map((m) => ({ slot: m.slot, tag: m.tag, speaker: null })), ...more });
const readText = (text) => {
  const file = join(mkdtempSync(join(tmpdir(), 'held-7976-')), HELD);
  writeFileSync(file, text);
  return readHeld(file, ITEM, markers, T0 + H);
};

test('7976 a parent two rows share stands once in the file, and both come back whole', () => {
  const parent = parentOf(1, 1000), a = copyOn(parent, 0), b = copyOn(parent, 1);
  const anc = { all: true, list: [parent] };
  const text = heldText(ITEM, [heldRow(a, T0, { anc }), heldRow(b, T0 + 1, { anc })], [], 200);
  assert.equal(text.split(toHex(parent.raw)).length - 1, 1, 'the parent\'s bytes once');
  const kept = JSON.parse(text);
  assert.deepEqual(Object.keys(kept.parents), [parent.txid]);
  assert.deepEqual(kept.postings.map((p) => p.anc.list), [[parent.txid], [parent.txid]]);
  const got = readText(text);
  assert.deepEqual(got.bad, []);
  assert.deepEqual(got.postings.map((p) => [p.txid, p.anc.all, p.anc.list.map((x) => [x.txid, toHex(x.raw)])]),
    [a, b].map((c) => [c.txid, true, [[parent.txid, toHex(parent.raw)]]]));
});

test('7976 a parent that is wrong or missing: its rows are left out and named, the others are read', () => {
  const one = parentOf(1, 100), two = parentOf(2, 100), a = copyOn(one, 0), b = copyOn(one, 1), c = copyOn(two, 0);
  const on = (x) => ({ anc: { all: true, list: [x] } });
  const good = JSON.parse(heldText(ITEM, [heldRow(a, T0, on(one)), heldRow(b, T0, on(one)), heldRow(c, T0, on(two))], [], 200));
  for (const [name, parents] of [['wrong', { ...good.parents, [one.txid]: toHex(two.raw) }], ['missing', { [two.txid]: good.parents[two.txid] }], ['no parents at all', undefined]]) {
    const got = readText(JSON.stringify({ ...good, parents }));
    assert.deepEqual(got.postings.map((p) => p.txid), name === 'no parents at all' ? [] : [c.txid], name);
    assert.equal(got.bad.length, name === 'no parents at all' ? 3 : 2, name);
  }
});

test('7976 a row too large for the file is passed over, the others are still taken', () => {
  const huge = parentOf(1, HELD_MAX_BYTES), small = parentOf(2, 100);
  const rows = [heldRow(copyOn(huge, 0), T0, { anc: { all: true, list: [huge] } }), ...[0, 1, 2].map((i) => heldRow(copyOn(small, i), T0 + 1 + i)),
    heldRow(copyOn(huge, 1), T0 + 9, { anc: { all: true, list: [huge] } })];
  const kept = JSON.parse(heldText(ITEM, rows, [], 200));
  assert.deepEqual(kept.postings.map((p) => p.txid), rows.slice(1, 4).map((r) => r.txid));
  assert.deepEqual(kept.parents, {});
});

test('7976 the text is never over its size: long speakers, several markers, shared and own parents', () => {
  const speaker = { creator: 'ab'.repeat(32), gameId: 'c4'.repeat(32), beaconMs: T0, unread: false };
  const long = { creator: '\u00e4"'.repeat(3000), gameId: 'c4'.repeat(32), beaconMs: T0, unread: false };
  for (const [who, width] of [[speaker, 15000], [long, 100]]) {
    const shared = parentOf(1, width);
    const rows = Array.from({ length: 300 }, (_, i) => {
      const own = parentOf(i + 2, width), tx = copyOn(own, 0);
      return heldRow(tx, T0 + i, { anc: { all: true, list: [shared, own] }, marks: [0, 1, 2].map((n) => ({ slot: DAY + n, tag: 'B:0123abcd', speaker: who })) });
    });
    const up = rows.slice(0, 5).map((r) => ({ txid: r.txid, raw: r.raw, seen: r.seen, atMs: T0, marks: r.marks }));
    const text = heldText(ITEM, rows, [], 200, up);
    const size = Buffer.byteLength(text), kept = JSON.parse(text);
    assert.ok(size <= HELD_MAX_BYTES, `${size}`);
    assert.ok(size > HELD_MAX_BYTES / 2, `the size is used: ${size}`);
    assert.ok(kept.postings.length + kept.givenUp.length <= 200);
  }
});

// THE REAL PASS WITH MANY COPIES ON MANY BIG PARENTS, in a process of its own with the heap of a small seat
if (process.env.HELD_COPIES_CHILD) {
  test('7976 copies child', async () => {
    const n = node(4, CHANGED); await n.at(T0 + 20 * MIN);
    n.parents = new Map(); n.anc = new Map(); n.more = new Map();
    for (let k = 0; k < 120; k++) {
      const p = parentOf(k); n.parents.set(p.txid, toHex(p.raw));
      for (let i = 0; i < 24; i++) { const c = copyOn(p, i); n.more.set(c.txid, toHex(c.raw)); n.anc.set(c.txid, p.txid); }
    }
    n.pool = [txidOf(CHANGED), ...n.parents.keys(), ...n.more.keys()];
    for (let t = 21; t <= 23; t++) {
      globalThis.gc();
      const heap = process.memoryUsage().heapUsed, from = performance.now();
      await n.at(T0 + t * MIN);
      console.log(`CHILD pass ${t}: ${Math.round(performance.now() - from)} ms, heap +${Math.round((process.memoryUsage().heapUsed - heap) / 1048576)} MB`);
    }
    const size = Buffer.byteLength(readFileSync(join(n.dir, HELD)));
    console.log(`CHILD text ${size} bytes`);
    assert.ok(size <= HELD_MAX_BYTES, `${size}`);
    assert.equal(n.said.filter((l) => l.dutyDay === 'held postings not written').length, 0);
    console.log('CHILD done');
  });
}

test('7976 24 copies on each of 120 big parents: the pass ends at a heap of 2 GB', () => {
  const env = { ...process.env, HELD_COPIES_CHILD: '1' };
  delete env.NODE_TEST_CONTEXT;
  const got = spawnSync(process.execPath, ['--max-old-space-size=2048', '--expose-gc', '--test-reporter=tap', '--test-name-pattern=7976 copies child', fileURLToPath(import.meta.url)],
    { env, encoding: 'utf8', timeout: 100000 });
  for (const line of String(got.stdout).split('\n').filter((l) => l.includes('CHILD'))) console.log(line);
  assert.equal(got.status, 0, `${got.signal} ${String(got.stderr).split('\n').filter((l) => /heap|memory/i.test(l)).slice(0, 2).join(' ')}`);
  assert.match(got.stdout, /CHILD done/);
});

// FULL, THE HONEST POSTING STAYS: a copy of a marker can only be made after it, so what was seen first goes last
/** `count` later copies on one parent of about 100 kvB in the node's mempool; -> their txids and the parent's */
function copies(n, count) {
  const p = parentOf(1);
  n.parents = new Map([[p.txid, toHex(p.raw)]]); n.anc = new Map(); n.more = new Map();
  for (let i = 0; i < count; i++) { const c = copyOn(p, i); n.more.set(c.txid, toHex(c.raw)); n.anc.set(c.txid, p.txid); }
  return { parent: p.txid, ids: [...n.more.keys()] };
}

for (const count of [6, 60, 250]) test(`7976 all leave by the fee floor, the honest one and ${count} later copies: a restart moves nothing`, async () => {
  await same(async (restart) => {
    const n = node(4, CHANGED); await n.at(T0 + 20 * MIN);
    const c = copies(n, count); n.pool = [txidOf(CHANGED), c.parent, ...c.ids]; await n.at(T0 + 25 * MIN);
    n.minFee = true; n.pool = []; await n.at(T0 + 30 * MIN);
    if (restart) n.restart();
    await n.at(T0 + 31 * MIN); n.spent = true; await n.at(T0 + 32 * MIN);
    return { held: n.held(), at: await minutes(n, 33 * MIN, 9 * H) };
  });
});

test('7976 the honest one leaves during the stop, 6 later copies stay: it is still held', async () => {
  const run = async (restart) => {
    const n = node(4, CHANGED); await n.at(T0 + 20 * MIN);
    const c = copies(n, 6); n.pool = [txidOf(CHANGED), c.parent, ...c.ids]; await n.at(T0 + 30 * MIN);
    if (restart) n.restart();
    n.pool = [c.parent, ...c.ids]; await n.at(T0 + 31 * MIN); n.pool = []; await n.at(T0 + 32 * MIN);
    return { held: n.held(), at: await minutes(n, 33 * MIN, 9 * H) };
  };
  const without = await run(false), with_ = await run(true);
  assert.equal(with_.held, without.held);
  assert.ok(Math.abs(with_.at - without.at) <= 1, `${with_.at} against ${without.at}`);   // the minute of the stop itself
});

test('7976 the honest one and 200 later copies in the mempool, it leaves during the stop: the full file kept it', async () => {
  const n = node(4, CHANGED); await n.at(T0 + 20 * MIN);
  const c = copies(n, 200); n.pool = [txidOf(CHANGED), c.parent, ...c.ids]; await n.at(T0 + 30 * MIN);
  assert.equal(JSON.parse(readFileSync(join(n.dir, HELD), 'utf8')).postings.length, 200, 'the file is full');
  n.restart();
  n.pool = [c.parent, ...c.ids]; await n.at(T0 + 31 * MIN);
  assert.ok(n.held(), 'its marker is still read as the mempool\'s');
});

test('7976 a full file: the longest known stays, the newest goes first, a row without a time counts as newest', () => {
  const p = parentOf(1, 100), tx = [0, 1, 2, 3].map((i) => copyOn(p, i));
  const rows = [heldRow(tx[0], null, { live: T0 }), heldRow(tx[1], T0 + 2), heldRow(tx[2], T0 + 1), heldRow(tx[3], T0 + 3)];
  const taken = (max) => JSON.parse(heldText(ITEM, rows, [], max)).postings.map((r) => r.txid);
  assert.deepEqual(taken(1), [tx[2].txid]);
  assert.deepEqual(taken(2), [tx[1].txid, tx[2].txid]);
  assert.deepEqual(taken(3), [tx[1].txid, tx[2].txid, tx[3].txid]);
  const up = { txid: tx[0].txid, raw: tx[0].raw, seen: T0 + 9, atMs: T0, marks: rows[0].marks };
  assert.equal(JSON.parse(heldText(ITEM, rows, [], 2, [up])).givenUp.length, 1, 'after the longest known, given up before live, however young');
});

for (const restart of [false, true]) test(`7976 the honest one leaves together with 250 later copies: it is held${restart ? ', also after a restart' : ''}`, async () => {
  const n = node(4, CHANGED); await n.at(T0 + 20 * MIN);
  const c = copies(n, 250); n.pool = [...c.ids, c.parent, txidOf(CHANGED)]; await n.at(T0 + 25 * MIN);
  n.pool = []; await n.at(T0 + 30 * MIN);
  if (restart) n.restart();
  await n.at(T0 + 31 * MIN);
  const file = JSON.parse(readFileSync(join(n.dir, HELD), 'utf8'));
  assert.ok(file.postings.length <= 200, 'bounded');
  assert.ok(file.postings.some((p) => p.txid === txidOf(CHANGED)), 'the honest one is among those held');
});

// MANY COPIES, ANYBODY'S TO WRITE, TAKE PLACES FROM EACH OTHER ONLY (kanban #7976): each on an input of its own, `slot` the day they name
const ME = txidOf(CHANGED);
function manyOf(n, count, slot = DAY, { item = ITEM, series = 7, from = 0 } = {}) {
  n.more ??= new Map();
  const ids = [];
  for (let i = 0; i < count; i++) {
    const raw = serializeUnsigned([{ txid: `5a${(from + i).toString(16).padStart(62, '0')}`, vout: 0 }], [dutyMarkerOutput(slot, item), seriesPublicationOutput(new Uint8Array(32).fill(series))].map(bytes), null);
    const id = txidOf(fromHex(raw));
    n.more.set(id, raw); ids.push(id);
  }
  return ids;
}
/** A block that holds `ids`, on the chain of node `n`. */
const inBlock = (n, ids) => n.blocks.push({ header: header(Math.floor((T0 + 11 * H + 10 * MIN) / 1000), 77), transactions: ids.map((t) => fromHex(n.more.get(t))) });
const fileRows = (n) => JSON.parse(readFileSync(join(n.dir, HELD), 'utf8')).postings.map((p) => p.txid);
const refusing = (opts) => { const n = node(1, CHANGED, opts); n.minFee = true; return n; };

test('7976 200 copies of yesterday\'s posting are mined while today\'s is held: it stays, no second grid', async () => {
  const n = refusing();
  const old = manyOf(n, 200, DAY - 1); n.pool = [...old]; await n.at(T0 - H);
  n.pool = [...old, ME]; await n.at(T0 + 20 * MIN);
  n.pool = [...old]; await n.at(T0 + 30 * MIN); assert.ok(n.held(), 'held before the block');
  n.pool = []; inBlock(n, old); await n.at(T0 + 40 * MIN);
  const before = n.posted;
  assert.ok(n.held());
  assert.equal(await n.run(45 * MIN, 95 * MIN) - before, 0);
});

test('7976 200 copies of yesterday\'s stay in the mempool, today\'s leaves during the stop: the file kept it', async () => {
  const n = refusing();
  const old = manyOf(n, 200, DAY - 1); n.pool = [...old]; await n.at(T0 - H);
  n.pool = [...old, ME]; await n.at(T0 + 20 * MIN);
  assert.ok(fileRows(n).includes(ME), 'in the file');
  const before = n.posted;
  n.restart(); n.pool = [...old]; await n.at(T0 + 30 * MIN);
  assert.ok(n.held());
  assert.equal(await n.run(35 * MIN, 95 * MIN) - before, 0);
});

test('7976 a fee raise: the replacement keeps the age of the original among 200 later copies', async () => {
  const n = refusing();
  // the original spends the same input as the replacement (CHANGED)
  const raw = serializeUnsigned([{ txid: '11'.repeat(32), vout: 0 }], [dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(7))].map(bytes), null);
  const orig = txidOf(fromHex(raw)); n.more = new Map([[orig, raw]]);
  n.pool = [orig]; await n.at(T0 + 15 * MIN);
  const c = manyOf(n, 200); n.pool = [orig, ...c]; await n.at(T0 + 20 * MIN);
  n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  n.pool = []; await n.at(T0 + 30 * MIN);
  assert.ok(n.held());
});

test('7976 5,100 later copies in the mempool: the file still names the honest one, and it is held after a restart', async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN);
  const c = manyOf(n, 5100); n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN); await n.at(T0 + 26 * MIN);
  assert.ok(fileRows(n).includes(ME));
  n.restart(); n.pool = []; await n.at(T0 + 30 * MIN);
  assert.ok(n.held());
});

test('7976 20,100 marker transactions of another item, then 200 later copies leave with the honest one: it is held', async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN);
  const f = manyOf(n, 20100, DAY, { item: 'nobody', from: 100000 }); n.pool = [ME, ...f]; await n.at(T0 + 25 * MIN);
  const c = manyOf(n, 200); n.pool = [ME, ...c]; await n.at(T0 + 28 * MIN);
  n.pool = []; await n.at(T0 + 30 * MIN);
  assert.ok(n.held());
});

test('7976 300 copies each of yesterday\'s, today\'s and tomorrow\'s posting at once: the first of each stays, in memory and file', async () => {
  // trusted: tomorrow's marker counts too, though its day has no order yet
  const n = refusing({ creators: [toHex(ORDER[0])] });
  const slots = [DAY - 1, DAY, DAY + 1], first = slots.map((slot, i) => manyOf(n, 1, slot, { from: 900000 + i })[0]);
  n.pool = [...first]; await n.at(T0 + 20 * MIN);
  const later = slots.flatMap((slot, i) => manyOf(n, 300, slot, { from: 1000 * i }));
  n.pool = [...first, ...later]; await n.at(T0 + 25 * MIN);
  const inFile = fileRows(n);
  assert.equal(inFile.length, 200);
  for (const id of first) assert.ok(inFile.includes(id), 'file');
  n.pool = []; await n.at(T0 + 30 * MIN);
  // yesterday's hold ended with its day: its rows are given up, 200 asked about in one pass, and take no place
  await n.at(T0 + 31 * MIN);
  const held = new Set(n.marks().filter((m) => m.height === null).map((m) => m.txid));
  assert.equal(held.size, 200);
  for (const id of first.slice(1)) assert.ok(held.has(id), 'memory');
});

test('7976 20 series of one day with 50 copies each: every series keeps its first, in memory and file', async () => {
  const n = refusing();
  const first = Array.from({ length: 20 }, (_, i) => manyOf(n, 1, DAY, { series: 30 + i, from: 900000 + i })[0]);
  n.pool = [...first]; await n.at(T0 + 20 * MIN);
  const later = first.flatMap((_, i) => manyOf(n, 50, DAY, { series: 30 + i, from: 1000 * (i + 1) }));
  n.pool = [...first, ...later]; await n.at(T0 + 25 * MIN);
  const inFile = fileRows(n);
  for (const id of first) assert.ok(inFile.includes(id), 'file');
  n.pool = []; await n.at(T0 + 30 * MIN);
  const held = new Set(n.marks().filter((m) => m.height === null).map((m) => m.txid));
  for (const id of first) assert.ok(held.has(id), 'memory');
});

test('7976 250 other series of tomorrow beside today\'s posting: it stays, in memory and file', async () => {
  const n = refusing({ creators: [toHex(ORDER[0])] });
  await n.at(T0 + 20 * MIN);
  const later = Array.from({ length: 250 }, (_, i) => manyOf(n, 1, DAY + 1, { series: 1 + i, from: 1000 + i })[0]);
  n.pool = [ME, ...later]; await n.at(T0 + 25 * MIN);
  const inFile = fileRows(n);
  assert.equal(inFile.length, 200); assert.ok(inFile.includes(ME), 'file');
  n.pool = []; await n.at(T0 + 30 * MIN);
  assert.ok(n.held(), 'memory');
});

/** today's marker and series on `inputs`: on the inputs of `manyOf(n, count, .., { from })` it replaces those copies in the mempool */
const change = { script: Uint8Array.from([0, 20, ...new Array(20).fill(8)]) };
const tx = (n, inputs, series = [7], slot = DAY) => { const raw = serializeUnsigned(inputs, [dutyMarkerOutput(slot, ITEM), ...series.map((s) => seriesPublicationOutput(new Uint8Array(32).fill(s))), change].map(bytes), null); const id = txidOf(fromHex(raw)); (n.more ??= new Map()).set(id, raw); return id; };
const input = (i) => ({ txid: `5a${i.toString(16).padStart(62, '0')}`, vout: 0 });
const list = (k, f) => Array.from({ length: k }, (_, i) => f(i));

// AN AGE IS NOT HANDED TO ANOTHER DAY'S POSTING (kanban #7976): 200 copies of today's posting replace copies of yesterday's
test('7976 200 copies of today\'s posting replace 200 of yesterday\'s: today\'s honest one stays, in memory and file', async () => {
  const n = refusing(); const old = manyOf(n, 200, DAY - 1); n.pool = [...old]; await n.at(T0 - H);
  n.pool = [...old, ME]; await n.at(T0 + 20 * MIN);
  const c = list(200, (i) => tx(n, [input(i)]));
  n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  assert.ok(fileRows(n).includes(ME), 'file');
  n.pool = []; await n.at(T0 + 30 * MIN); await n.at(T0 + 31 * MIN);
  assert.ok(n.held(), 'memory');
});

test('7976 one old transaction of 200 inputs replaced by 200 copies, the copies then shown spent: no second grid', async () => {
  const n = refusing(); const big = tx(n, list(200, input), [7], DAY - 1); n.pool = [big]; await n.at(T0 - H);
  n.pool = [big, ME]; await n.at(T0 + 20 * MIN);
  const c = list(200, (i) => tx(n, [input(i)])); n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  n.pool = []; n.spent = true; const before = n.posted;
  assert.equal(await n.run(30 * MIN, 115 * MIN) - before, 0);
  assert.ok(n.held());
});

// THE LONGEST KNOWN OF A GROUP STANDS FIRST, in the mempool or out of it (kanban #7976)
test('7976 200 later copies left and the honest one is in the mempool: the file names it', async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN);
  const c = manyOf(n, 200); n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  n.pool = [ME]; await n.at(T0 + 26 * MIN);
  assert.ok(fileRows(n).includes(ME));
});

test('7976 200 later copies left, a restart, then the honest one leaves: it is held', async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN);
  const c = manyOf(n, 200); n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  n.pool = [ME]; await n.at(T0 + 26 * MIN);
  n.restart(); await n.at(T0 + 30 * MIN); n.pool = []; await n.at(T0 + 35 * MIN);
  assert.ok(n.held());
});

test('7976 200 later copies left, a restart, the honest one leaves, the copies are shown spent: no second grid', async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN); const c = list(200, (i) => tx(n, [input(i)])); n.pool = [ME, ...c]; await n.at(T0 + 25 * MIN);
  n.pool = [ME]; await n.at(T0 + 26 * MIN); n.restart(); await n.at(T0 + 27 * MIN); n.pool = []; await n.at(T0 + 28 * MIN); n.spent = true;
  assert.equal(await n.run(30 * MIN, 115 * MIN), 0);
});

// ROWS PAST THEIR HOLD DO NOT HOLD UP THE NEXT RANK (kanban #7976): all end at 10:00Z, however many they are
for (const count of [200, 2000, 20000]) test(`7976 ${count} copies end with the honest one at 10:00Z: the next rank posts at minute 4, as with 200`, async () => {
  const n = refusing(); await n.at(T0 + 20 * MIN); n.pool = [ME, ...manyOf(n, count)]; await n.at(T0 + 9 * H + 59 * MIN); n.pool = [];
  for (let t = 10 * H + MIN; t <= 12 * H + 5 * MIN && !n.posted; t += MIN) await n.at(T0 + t);
  assert.ok(n.firstPostAt !== null && n.firstPostAt <= T0 + 10 * H + 4 * MIN, `posted at ${n.firstPostAt === null ? 'never' : (n.firstPostAt - T0) / MIN - 600} min after 10:00Z`);
  assert.equal(n.marks().filter((m) => m.height === null).length, 0, 'none stands');
});
