// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS OF A SLASH, UNTIL WHEN, AND WHERE A SEAT THAT LACKS IT GETS IT (kanban #6134 step 2, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). Real start
// transactions on one chain whose blocks can be taken back; each seat has its own store and runs the pass the server runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { tweakPoint } from '../src/curve.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { KEPT_FOR_GOOD, keptUntil, slashEntryBytes } from '../src/slash-keep.js';
import { createSlashStarts, spentHoldsOf, startedIn, startsAmong, whereScanned } from '../src/slash-starts.js';
import { askInTurn } from '../src/peer-read.js';
import { openStore } from '../src/store.js';
import { pruneRelayed, pruneTranscripts, pruneUnusedRounds } from '../src/transcript-prune.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const person = (n) => { const secret = taggedHash('ARENA/test/SlashKeeps', Uint8Array.from([n])); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const display = (internal) => toHex(Uint8Array.from(internal).reverse());
const range = (n) => Array.from({ length: n }, (_, i) => i);
const p2tr = (n) => fromHex(`5120${toHex(b32(n))}`);
const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const BOND = 1_000_000n, census = person(90), ROUND = b32(0x51), RID = toHex(ROUND);
const txOf = (inputs, outputs, witnesses = inputs.map(() => [new Uint8Array(64)])) => {
  const raw = serializeSpend({ version: 2, locktime: 0, inputs: inputs.map(([txid, vout]) => ({ txid: fromHex(txid).reverse(), vout, sequence: 0xfffffffd })), outputs, witnesses });
  return { raw, tx: parseTransaction(raw), txid: display(parseTransaction(raw).txid) };
};

/**
 * One chain: `mine(...txs)` puts them in the next block, `back(n)` takes the last n blocks away. `pruned`: why its node hands out no block, below `prunedBelow` or none at all;
 * `scanned`: how far the seat's scan of the census keys has come; `out`: [{ node, from, to }], the blocks at which a node's newest advertisement says serving = false; `noIndex`: its
 * node has no transaction index, so a transaction is found in the 12 blocks below where it is looked for alone; `undo`: its node names what the inputs of a block's transactions spent;
 * `over`: the starts whose slash is long over (its hold spent more than 31 days ago and its escrow closed), which no census names any more; `oldKept`: the censuses are as a build
 * before `heldStarts` kept them; `noCensus`: the blocks whose census does not read; `standing`: the census keys that stand on it, as the seat's scan of them reads.
 */
function chainAt(height) {
  const blocks = [], c = {
    first: height + 1, get tip() { return height + blocks.length; }, read: [], pruned: null, prunedBelow: Infinity, scanned: Infinity, out: [], noIndex: false, undo: false, over: new Set(), oldKept: false, noCensus: new Set(), standing: [{ epoch: 0, publicKey: census.key, height: 0 }],
    mine: (...txs) => { blocks.push(txs); return c.tip; }, skip: (to) => { while (c.tip < to) c.mine(); }, back: (n) => blocks.splice(-n),
    all: (to = c.tip) => blocks.flatMap((txs, i) => txs.map((t) => ({ ...t, height: height + 1 + i }))).filter((t) => t.height <= to),
    spender: (txid, vout, to) => c.all(to).find((t) => t.tx.inputs.some((i) => display(i.previousTxid) === txid && i.previousVout === vout)),
    rawTx: async (txid, near) => { const t = c.all().find((x) => x.txid === txid); return t && (!c.noIndex || (near >= t.height && near - t.height <= 12)) ? t.raw : null; },
    prevoutsOf: async (txid) => { if (!c.undo) throw new Error('no previous outputs'); return c.all().find((t) => t.txid === txid).tx.inputs.map((i) => c.all().find((t) => t.txid === display(i.previousTxid))?.tx.outputs[i.previousVout] ?? null); },
    txOut: async (txid, vout) => { const t = c.all().find((x) => x.txid === txid); return t && t.tx.outputs[vout] && !c.spender(txid, vout) ? { sats: t.tx.outputs[vout].value, script: toHex(t.tx.outputs[vout].script), confirmations: c.tip - t.height + 1 } : null; },
    spenderOf: async (txid, vout, from, to) => { c.read.push([from, to]); const s = c.spender(txid, vout, to); return s && s.height >= from ? { txid: s.txid, height: s.height } : null; },
  };
  return c;
}
/** A bond under the census key `key`, and the starts of it: each filer's has its own fee coin, so its own txid. */
const bondOf = (n, node = person(40 + n), key = census) => {
  const made = txOf([[toHex(b32(0xc0 + n)), 0]], [{ value: 1n, script: p2tr(1) }, { value: BOND, script: p2tr(0x74) }]), proofBytes = Uint8Array.of(7, 7, n), proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
  const startBy = (filer) => {
    const coin = txOf([[toHex(b32(0xd0 + filer)), n]], [{ value: 700n, script: p2tr(0x73) }]);
    const start = txOf([[made.txid, 1], [coin.txid, 0]], [{ value: BOND, script: p2tr(0x75) }, arbitrationCommitment(proofId, 100, new TextEncoder().encode('arena'))],
      [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(node.key, key.key), new Uint8Array(65)], [new Uint8Array(64)]]);
    return { ...start, coin };
  };
  return { n, node, key, made, proofBytes, proofId, startBy };
};
const spendHold = (start) => txOf([[start.txid, 0]], [{ value: BOND - 500n, script: p2tr(0x76) }]);

/**
 * Seats beside one chain. `censusAt(h)` is the census main.js keeps of a block: each bond under a census key that stands, unspent or started at that height, among `entries`, or among `excluded` while its node says
 * serving = false, and `heldStarts` the start of each bond, under whatever key, whose hold is spent by then and whose slash is not `over`; `startsIn` what main.js lists off whole
 * blocks. The started bonds are read by the seat's own startedIn and the open slashes by its own spentHoldsOf over the keys that stand, each behind its own gate of the scan (main.js, server.js).
 */
function seatsOn(c, bonds, { seats = range(3).map((i) => person(1 + i)), doors = new Map(), store = () => new DatabaseSync(':memory:') } = {}) {
  const urlOf = (k) => `http://seat-${k}`, runs = new Map(), dbs = new Map(), asked = [], logs = [], censusReads = [], listed = [];
  const censusAt = (h) => {
    const stand = bonds.flatMap(({ made, node, key }) => {
      if (!c.all(h).some((t) => t.txid === made.txid) || !c.standing.some((k) => toHex(k.publicKey) === key.hex)) return [];
      const by = c.spender(made.txid, 1, h), hold = by && !c.spender(by.txid, 0, h) && by.tx.outputs[0].value === BOND ? { txid: toHex(by.tx.txid), vout: 0, height: by.height } : null;
      return by && !hold ? [] : [{ pubkey: node.key, txid: made.tx.txid, vout: 1, bondSats: String(BOND), script: p2tr(0x74), ...(hold ? { hold } : {}), advert: { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: node.key, bondMaturityHeight: 600 } }];
    });
    const out = (e) => c.out.some((o) => o.node.hex === toHex(e.pubkey) && o.from <= h && h <= o.to);
    const heldStarts = bonds.flatMap(({ made, key }) => {
      const by = c.all(h).some((t) => t.txid === made.txid) && c.spender(made.txid, 1, h);
      return by && by.tx.outputs[0].value === BOND && c.spender(by.txid, 0, h) && !c.over.has(by.txid) ? [{ key: key.hex, txid: toHex(by.tx.txid), height: by.height }] : [];
    });
    return { ...(c.oldKept ? {} : { heldStarts }), entries: [...stand.filter((e) => !out(e)), ...[...seats.map((s) => s.key), ...[...doors.keys()].map(fromHex)].map((key) => ({ pubkey: key, txid: b32(1), vout: 0, bondSats: String(BOND), advert: {} }))],
      excluded: stand.filter(out).map((e) => ({ ...e, step: 'update', why: 'the newest update of that node says serving = false' })) };
  };
  const fetchFn = async (url) => {
    const u = new URL(url), k = u.host.slice(5), answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
    asked.push([k, u.pathname]);
    if (doors.has(k)) return answer(doors.get(k)(u));
    if (!runs.has(k)) return answer({}, 404);
    if (u.pathname === '/slash-releases') return answer({ node: k, starts: runs.get(k).list() });
    return u.pathname === '/slash-release' ? answer(runs.get(k).served(u.searchParams.get('start'))) : answer({}, 404);
  };
  const start = (p) => {
    if (!dbs.has(p.hex)) dbs.set(p.hex, store());
    runs.set(p.hex, createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: dbs.get(p.hex), tweakPoint, tipHeight: async () => c.tip, entriesAtTip: async () => censusAt(c.tip).entries,
      startedAtTip: async () => startedIn(censusAt(c.tip)), startedAt: whereScanned(() => c.scanned, async (h) => { censusReads.push(h); return c.noCensus.has(h) ? null : startedIn(censusAt(h)); }),
      spentAtTip: async () => whereScanned(() => c.scanned, async (h) => spentHoldsOf(censusAt(h), c.standing))(c.tip),
      startsIn: async (from, to) => { listed.push([from, to]); if (c.pruned && from < c.prunedBelow) throw new Error(c.pruned); return startsAmong(c.all(to).filter((t) => t.height >= from)); },
      rawTx: c.rawTx, prevoutsOf: c.prevoutsOf, txOut: c.txOut, unspent: async (t, v) => !!(await c.txOut(t, v)), spenderOf: c.spenderOf,
      fetchProof: async (id) => bonds.find((b) => toHex(b.proofId) === toHex(id))?.proofBytes ?? null, judge: Object.assign(async () => ({ verdict: null, why: 'not judged here' }), { read: () => ({ ok: true, roundId: ROUND, contract: { censusHeight: 90 } }) }),
      panelsOf: () => ({ ok: false }), lossesFor: async () => ({ ok: false }), send: async () => { throw new Error('nothing is sent here'); }, urlOf, fetchFn, log: (l) => logs.push(l) }));
  };
  for (const p of seats) start(p);
  const rows = (p) => dbs.get(p.hex).prepare('SELECT start, height, round_id FROM slash_holds ORDER BY start').all().map((r) => [r.start, r.height, r.round_id]);
  return { c, seats, start, rows, asked, logs, censusReads, listed, censusAt, db: (p) => dbs.get(p.hex), run: (p) => runs.get(p.hex),
    /** A pass, and the listing of the chain beside it. */
    pass: async (list = seats) => { for (const p of list) { await runs.get(p.hex).pass(); await runs.get(p.hex).readMissed(); } } };
}
/** A bond at block 101, started by filer 1 at block 110. */
async function started({ spent = false, ...o } = {}) {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), other = bond.startBy(2);
  c.mine(bond.made, first.coin, other.coin);
  const w = seatsOn(c, [bond], o);
  c.skip(109); c.mine(first);
  await w.pass();
  if (spent) { c.mine(spendHold(first)); await w.pass(); }
  for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, 110, RID]]);
  return { c, w, bond, first, other };
}

// ---- THE START ROWS (#6243, #6248) ----
test('#6248: a start mined again at another height has that height at every seat, with its hold unspent or already spent', async () => {
  for (const spent of [false, true]) {
    const { c, w, first } = await started({ spent });
    c.back(spent ? 2 : 1); c.mine(); c.mine(); c.mine(first);
    if (spent) c.mine(spendHold(first));
    await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, 112, RID]], `spent ${spent}`);
  }
});

test('a start whose hold this seat cannot rebuild is said once in its log, not passed over in silence', async () => {
  const { w, first } = await started();
  for (let i = 0; i < 3; i++) await w.pass();
  assert.equal(w.logs.filter((l) => l.includes(`start ${first.txid.slice(0, 16)}: this seat cannot rebuild the hold it pays`)).length, w.seats.length, 'once at each seat, however many passes');
});

test('#6243: another filer\'s start mined in its place takes the row\'s place, and a start on the chain no more has none', async () => {
  for (const spent of [false, true]) {
    const { c, w, first, other } = await started({ spent });
    c.back(spent ? 2 : 1); c.mine(other);
    if (spent) c.mine(spendHold(other));
    c.mine();
    await w.pass();
    // WITH THE HOLD SPENT NO CENSUS SHOWS THE BOND STARTED ANY MORE: the old row goes, and the census at the tip names the new start as a slash still open, so it is read off its block
    for (const p of w.seats) assert.deepEqual(w.rows(p), [[other.txid, 110, RID]], `spent ${spent}`);
    if (spent) continue;
    c.back(2); c.mine(); c.mine(); c.mine();
    await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [], 'the bond is unspent again');
    c.mine(first); await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, c.tip, RID]], 'and started again');
  }
});

test('a seat that was down through the reorg corrects its row when it is back, 300 blocks later, and reads no block for it any more once it did', async () => {
  const { c, w, first } = await started({ spent: true });
  c.back(2); c.mine(); c.mine(first); c.mine(spendHold(first)); c.skip(412);
  const [p] = w.seats;
  w.start(p);
  await w.pass([p]);
  assert.deepEqual(w.rows(p), [[first.txid, 111, RID]]);
  const read = c.read.length;
  for (const h of [413, 414]) { c.skip(h); await w.pass([p]); }
  assert.equal(c.read.length, read);
});

test('a seat that cannot read what spent the bond keeps the row as it is', async () => {
  const { c, w, first } = await started({ spent: true });
  c.spenderOf = async () => { throw new Error('Block not available (pruned data)'); };
  const [p] = w.seats;
  w.start(p); c.mine(); await w.pass([p]);
  assert.deepEqual(w.rows(p), [[first.txid, 110, RID]]);
});

// ---- THE STARTS A SEAT MISSED (slash-starts.js): listed off its own chain, held against its own census; no peer names one ----
/**
 * Two bonds of the round, made at block 101. The first is started at 110 and its hold spent at 111: it lived one block, and no census but block 110's shows it. The second is started at
 * 112. Block 113 has a transaction that is no start and one of a start's shape that spends no bond. Then a seat with a new store, beside peers that answer as `doors` say. The first
 * bond's slash is long `over`, so no census names it and only a round that asks finds it; with `over` false it is still open.
 */
function missed(doors = new Map(), { over = true } = {}) {
  const c = chainAt(100), [a, b] = [bondOf(1), bondOf(2)], first = a.startBy(1), second = b.startBy(1), late = person(20);
  const plain = txOf([[toHex(b32(0xee)), 0]], [{ value: 5n, script: p2tr(3) }]);
  const forged = txOf([[toHex(b32(0xef)), 0]], [{ value: BOND, script: p2tr(0x75) }, arbitrationCommitment(a.proofId, 100, new TextEncoder().encode('arena'))], [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(person(66).key, census.key), new Uint8Array(65)]]);
  c.mine(a.made, b.made, first.coin, second.coin); c.skip(109); c.mine(first); c.mine(spendHold(first)); c.mine(second); c.mine(plain, forged); c.skip(125);
  if (over) c.over.add(first.txid);
  const w = seatsOn(c, [a, b], { seats: [late], doors });
  return { c, w, late, first, second, forged, rows: () => w.rows(late), lacks: (from = 90, to = 112) => w.run(late).lacksStart(from, to) };
}
const inOrder = (...rows) => rows.sort((x, y) => (x[0] < y[0] ? -1 : 1));
const NOT_LISTED = /this seat has not read its own chain for the slash starts of blocks 90 to \d+ yet/, NOT_READ = /the slash start [0-9a-f]{16} of block \d+ is not read here yet/;
const namesNoStart = (w) => assert.ok(w.asked.every(([, path]) => path !== '/slash-releases'), 'no peer is asked which starts there are');

test('a seat with a new store lists the starts it missed off its own chain once a round asks, one whose hold lived a single block too', async () => {
  const { w, first, second, rows, lacks } = missed();
  await w.pass();
  assert.deepEqual([rows(), w.listed], [[[second.txid, 112, RID]], []], 'the census at the tip shows the second alone, and no block is listed before a round asks');
  assert.match(await lacks(), NOT_LISTED);
  assert.deepEqual(w.listed, [], 'not at the asking, where it is more than the last blocks');
  await w.pass();
  assert.deepEqual([await lacks(), rows(), w.listed, w.censusReads], [null, inOrder([first.txid, 110, RID], [second.txid, 112, RID]), [[90, 119]], [110, 113]], 'one read of the chain, and a census for each block with a start it had no row of');
  for (const h of [126, 127]) { w.c.skip(h); await w.pass(); }
  assert.deepEqual([await lacks(90, 127), w.listed, w.censusReads], [null, [[90, 119], [120, 120], [121, 121], [122, 127]], [110, 113]], 'then a block a block, the last six at the asking, and no census more');
  namesNoStart(w);
});

test('no list of a peer decides anything: wrong heights, made-up starts, silence, 3 of 8 and all of them leave every answer, row and read as with no peer at all', async () => {
  const peers = range(8).map((i) => person(21 + i).hex), ref = missed(), silent = () => { throw new Error('no answer'); };
  const lies = { starts: [null, 7, { start: 'zz', height: 1 }, { start: ref.first.txid, height: 105 }, { start: ref.second.txid, height: 300 }, { start: ref.forged.txid, height: 113 },
    ...range(500).map((i) => ({ start: toHex(taggedHash('ARENA/test/Lie', Uint8Array.of(i & 255, i >> 8))), height: 100 + (i % 20) }))] };
  /** What a new seat answers, keeps and reads beside peers that answer so. */
  const read = async (doors = new Map()) => {
    const m = missed(doors);
    await m.w.pass();
    const before = await m.lacks();
    await m.w.pass();
    namesNoStart(m.w);
    return [before, await m.lacks(), m.rows(), m.w.listed, m.w.censusReads];
  };
  const alone = await read();
  assert.deepEqual(alone.slice(1), [null, inOrder([ref.first.txid, 110, RID], [ref.second.txid, 112, RID]), [[90, 119]], [110, 113]]);
  const ways = { 'all 8 lie': () => () => lies, '3 of 8 lie': (i) => () => (i < 3 ? lies : { starts: [] }), 'nobody answers': () => silent, 'all 8 name nothing': () => () => ({ starts: [] }) };
  for (const [name, door] of Object.entries(ways)) assert.deepEqual(await read(new Map(peers.map((k, i) => [k, door(i)]))), alone, name);
});

test('a start found while the scan of the census keys is behind its block is not taken for none: the seat waits, says so once, and reads it when the scan is there', async () => {
  const { c, w, first, second, rows, lacks } = missed();
  await w.pass();
  c.scanned = 105;
  await lacks();
  for (let i = 0; i < 3; i++) await w.pass();
  assert.match(await lacks(), new RegExp(`this seat cannot read the slash start ${first.txid.slice(0, 16)} of block 110 yet: its scan of the census keys has not come that far`));
  assert.equal(await lacks(111, 112), null, 'a start of another time is of no matter');
  assert.deepEqual([rows(), w.logs.filter((l) => l.includes(`cannot read the slash start ${first.txid.slice(0, 16)}`)).length], [[[second.txid, 112, RID]], 1]);
  c.scanned = Infinity;
  await w.pass();
  assert.deepEqual([await lacks(), rows()], [null, inOrder([first.txid, 110, RID], [second.txid, 112, RID])]);
});

test('a start a reorg takes off stops nothing once it is gone, and mined again it is read where it is then', async () => {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), late = person(20);
  c.mine(bond.made, first.coin); c.skip(109); c.mine(first); c.mine(spendHold(first)); c.skip(113);
  c.over.add(first.txid);
  const w = seatsOn(c, [bond], { seats: [late] }), lacks = (to) => w.run(late).lacksStart(90, to);
  assert.match(await lacks(113), NOT_LISTED);
  await w.pass();
  assert.match(await lacks(113), NOT_READ, 'found in the last blocks, at the asking');
  c.back(4); c.skip(113);
  await w.pass();
  assert.deepEqual([await lacks(113), w.rows(late)], [null, []], 'the census of block 110 shows no started bond any more');
  c.mine(first); c.mine(spendHold(first));
  assert.match(await lacks(115), NOT_READ);
  await w.pass();
  assert.deepEqual([await lacks(115), w.rows(late)], [null, [[first.txid, 114, RID]]]);
});

test('a seat whose Bitcoin node does not hand out the blocks takes no start it could not look for as none: it waits, says why once, and goes on when it can read them', async () => {
  const { c, w, first, second, rows, lacks } = missed(), PRUNED = 'Block not available (pruned data)';
  c.pruned = PRUNED;
  for (let i = 0; i < 3; i++) { await lacks(); await w.pass(); }
  assert.match(await lacks(), /this seat cannot read its own chain for the slash starts of blocks 90 to 112 \(Block not available \(pruned data\)\): it signs nothing of that round until its Bitcoin node hands those blocks out/);
  assert.deepEqual([rows(), w.logs.filter((l) => /cannot read the blocks 90 to 119 of its own chain for slash starts/.test(l)).length], [[[second.txid, 112, RID]], 1]);
  c.pruned = null;
  await w.pass();
  assert.deepEqual([await lacks(), rows()], [null, inOrder([first.txid, 110, RID], [second.txid, 112, RID])]);
  c.pruned = PRUNED;
  assert.match(await lacks(90, 125), /this seat cannot read the blocks 120 to 125 of its own chain for slash starts \(Block not available/, 'the last blocks, read at the asking, alike');
  c.pruned = null;
  assert.equal(await lacks(90, 125), null);
});

test('an old block this seat cannot read keeps no newer round waiting: the blocks are listed from the tip down, to the very block its node hands out', async () => {
  const { c, w, first, second, rows, lacks } = missed(), CANNOT = /cannot read its own chain for the slash starts of blocks 90 to 112 \(Block not available \(pruned data\)\)/;
  Object.assign(c, { pruned: 'Block not available (pruned data)', prunedBelow: 105 });
  await w.pass();
  await lacks();                                  // a round that reaches below what the node has asks first
  for (let i = 0; i < 12; i++) await w.pass();
  assert.match(await lacks(), CANNOT, 'the round that reaches into blocks it cannot read waits');
  assert.deepEqual([await lacks(105, 125), await lacks(108, 112), rows()], [null, null, inOrder([first.txid, 110, RID], [second.txid, 112, RID])], 'a round of the blocks it has lacks nothing');
  assert.equal(w.logs.filter((l) => /of its own chain for slash starts/.test(l)).length, 1, 'said once');
  c.pruned = null;
  for (let i = 0; i < 2; i++) await w.pass();
  assert.equal(await lacks(), null);
});

// ---- A SLASH STILL OPEN, AT A SEAT WITH NO ROW OF IT: the census at the tip names its start, and no round has to ask ----
test('a seat with a new store reads a slash that is still open off its own chain with no round asking: the tip\'s census names its start, one census of that block, no block listed, no peer', async () => {
  const { w, first, second, rows } = missed(new Map(), { over: false });
  await w.pass();
  assert.deepEqual([rows(), w.listed, w.censusReads], [inOrder([first.txid, 110, RID], [second.txid, 112, RID]), [], [110]]);
  for (const h of [126, 127]) { w.c.skip(h); await w.pass(); }
  assert.deepEqual([w.listed, w.censusReads], [[], [110]], 'and nothing more is read for it at the tips after');
  namesNoStart(w);
});

test('a chain without a slash costs a seat no read: no block listed and no census of a block, whatever the tip', async () => {
  const c = chainAt(100), bond = bondOf(1), w = seatsOn(c, [bond], { seats: [person(20)] });
  c.mine(bond.made);
  for (const h of [110, 111, 125]) { c.skip(h); await w.pass(); }
  assert.deepEqual([w.listed, w.censusReads, w.censusAt(125).heldStarts], [[], [], []]);
});

test('a seat that was down for the blocks in which a hold was started and spent reads that start when it is back, its other rows kept and no round asking', async () => {
  const c = chainAt(100), [a, b] = [bondOf(1), bondOf(2)], first = a.startBy(1), second = b.startBy(1);
  c.mine(a.made, b.made, first.coin, second.coin); c.skip(109); c.mine(first);
  const w = seatsOn(c, [a, b]), [down, ...up] = w.seats;
  await w.pass();
  c.mine(); c.mine(second); await w.pass(up);
  c.mine(spendHold(second)); await w.pass(up);
  c.skip(120);
  assert.deepEqual([w.rows(down), w.censusAt(120).entries.filter((e) => e.hold).length], [[[first.txid, 110, RID]], 1], 'no census shows the second bond started any more');
  w.start(down);
  await w.pass([down]);
  for (const p of w.seats) assert.deepEqual(w.rows(p), inOrder([first.txid, 110, RID], [second.txid, 112, RID]));
  assert.deepEqual([w.listed, w.censusReads], [[], [112]], 'one census, of the block the tip names');
});

test('a census kept before it named the open slashes says nothing of them, which is not that there are none: the seat asks again and reads the start once a census names it', async () => {
  const stands = [{ epoch: 0, publicKey: fromHex('aa'), height: 0 }], names = (key) => ({ heldStarts: [{ key, txid: `01${'00'.repeat(31)}`, height: 7 }] });
  assert.deepEqual([spentHoldsOf({ entries: [] }, stands), spentHoldsOf({ entries: [], heldStarts: [] }, stands), spentHoldsOf(names('aa'), stands), spentHoldsOf(names('ab'), stands), spentHoldsOf({ entries: [] }, [])],
    [null, [], [{ start: `${'00'.repeat(31)}01`, height: 7 }], [], null], 'under a key that stands, and not known is not known whatever stands');
  const { c, w, first, second, rows } = missed(new Map(), { over: false });
  c.oldKept = true;
  for (let i = 0; i < 2; i++) await w.pass();
  assert.deepEqual([rows(), w.censusReads], [[[second.txid, 112, RID]], []], 'nothing is asked of a census that does not say');
  c.oldKept = false;
  await w.pass();
  assert.deepEqual([rows(), w.censusReads], [inOrder([first.txid, 110, RID], [second.txid, 112, RID]), [110]], 'the same tip, read again: what did not say is not remembered as none');
});

test('a hundred starts a stranger made under a key of his own cost a seat no census: the tip\'s census names them, and the seat takes the starts under a census key that stands on its chain alone', async () => {
  const c = chainAt(100), stranger = person(77), fakes = range(100).map((i) => bondOf(10 + i, person(150), stranger)), bond = bondOf(1), first = bond.startBy(1), late = person(20);
  const starts = fakes.map((f) => f.startBy(1));
  c.mine(bond.made, first.coin, ...fakes.map((f) => f.made), ...starts.map((x) => x.coin)); c.skip(109);
  starts.forEach((x, i) => c.mine(x, ...(i ? [spendHold(starts[i - 1])] : [])));
  c.mine(spendHold(starts.at(-1))); c.skip(214); c.mine(first); c.mine(spendHold(first)); c.skip(230);
  const w = seatsOn(c, [...fakes, bond], { seats: [late] });
  assert.deepEqual([w.censusAt(230).heldStarts.length, new Set(w.censusAt(230).heldStarts.map((x) => x.height)).size, range(100).flatMap((i) => startedIn(w.censusAt(110 + i)))], [101, 101, []],
    'a hundred blocks with a start that started no bond the census counts, before the true one');
  await w.pass();
  assert.deepEqual([w.rows(late), w.censusReads, w.listed], [[[first.txid, 215, RID]], [215], []], 'one pass and one census: of the true start\'s block');
});

test('the tip\'s census is not asked for its open slashes before the scan of the census keys is at the tip: such a census leaves out bonds, and what it names is not all there is', async () => {
  const { c, w, first, second, rows } = missed(new Map(), { over: false });
  c.scanned = 124;
  for (let i = 0; i < 2; i++) await w.pass();
  assert.deepEqual([rows(), w.censusReads], [[[second.txid, 112, RID]], []]);
  c.scanned = 125;
  await w.pass();
  assert.deepEqual(rows(), inOrder([first.txid, 110, RID], [second.txid, 112, RID]));
});

test('a start the tip\'s census names is held to the chain like any other: taken off by a reorg it has no row, and mined again at another height it is read there', async () => {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), late = person(20);
  c.mine(bond.made, first.coin); c.skip(109); c.mine(first); c.mine(spendHold(first)); c.skip(113);
  const w = seatsOn(c, [bond], { seats: [late] }), lacks = (to) => w.run(late).lacksStart(108, to);
  await w.pass();
  assert.deepEqual(w.rows(late), [[first.txid, 110, RID]]);
  c.back(4); c.skip(113);
  await w.pass();
  assert.deepEqual([w.rows(late), await lacks(113), w.censusAt(113).heldStarts], [[], null, []], 'the bond is unspent again: no row, nothing named, and a round of those blocks lacks nothing');
  c.mine(first); c.mine(spendHold(first));
  await w.pass();
  assert.deepEqual([w.rows(late), w.censusReads], [[[first.txid, 114, RID]], [110, 114]]);
});

test('a named start whose block\'s census does not read is not taken for none, and a reorg that mines it elsewhere meanwhile is followed: the seat says so once, a round of that time waits, and it is read where it is then', async () => {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), late = person(20);
  c.mine(bond.made, first.coin); c.skip(109); c.mine(first); c.mine(spendHold(first)); c.skip(125);
  const w = seatsOn(c, [bond], { seats: [late] }), lacks = (from, to) => w.run(late).lacksStart(from, to), said = () => w.logs.filter((l) => l.includes(`cannot read the slash start ${first.txid.slice(0, 16)}`));
  c.noCensus.add(110);
  for (let i = 0; i < 3; i++) await w.pass();
  assert.deepEqual([w.rows(late), said().length], [[], 1]);
  assert.match(said()[0], /of block 110 yet .*until it can, it signs no table and no closing of a round of that time/);
  assert.match(await lacks(108, 112), new RegExp(`this seat cannot read the slash start ${first.txid.slice(0, 16)} of block 110 yet`));
  assert.equal(await lacks(111, 112), null, 'a round of another time is not held up');
  c.oldKept = true; c.mine();
  await w.pass();
  assert.match(await lacks(108, 112), /cannot read the slash start/, 'a census that does not say gives up nothing that was found');
  c.oldKept = false;
  c.back(17); c.skip(113); c.mine(first); c.mine(spendHold(first)); c.skip(127);
  await w.pass();
  assert.deepEqual([w.rows(late), await lacks(108, 116)], [[[first.txid, 114, RID]], null], 'named at block 114 now, whose census reads');
});

test('a start counts whatever its node says of itself: stepped out in the very block of its start and back in the next, a seat that was up and one that comes later keep the same row', async () => {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), early = person(1), late = person(20);
  c.mine(bond.made, first.coin); c.skip(109);
  c.out.push({ node: bond.node, from: 110, to: 110 });
  const w = seatsOn(c, [bond], { seats: [early, late] }), whole = (p) => w.db(p).prepare('SELECT start, height, round_id, proof_id, node, bond, census_key, rate, hold_value, hex(hold_script) AS script, slash_height FROM slash_holds').all().map((r) => ({ ...r }));
  c.mine(first);
  assert.deepEqual([w.censusAt(110).entries.filter((e) => e.hold).length, w.censusAt(110).excluded.length], [0, 1], 'the census of that block counts no started bond: its node is left out');
  await w.pass([early]);
  c.mine(spendHold(first)); c.skip(125);
  assert.deepEqual([...w.censusAt(111).entries, ...w.censusAt(111).excluded].filter((e) => e.hold), [], 'and the node is back in a block whose census has the bond no more');
  await w.pass([early]);
  assert.deepEqual(w.rows(early), [[first.txid, 110, RID]], 'the seat that was up read it at the tip, among the bonds the census left out');
  await w.pass([late]);
  assert.match(await w.run(late).lacksStart(90, 112), NOT_LISTED);
  await w.pass([late]);
  assert.deepEqual([await w.run(late).lacksStart(90, 112), whole(late)], [null, whole(early)], 'the seat that comes later reads it off the census of the start\'s own block, the same row field for field');
  assert.notEqual(whole(late)[0].rate, null);
});

test('a node that steps out after its bond was started, and stays out, takes the start off no seat: the pass reads the bond at the tip as before', async () => {
  const { c, w, bond, first } = await started();
  c.out.push({ node: bond.node, from: 111, to: Infinity });
  c.skip(120);
  const late = person(20);
  w.start(late);
  await w.pass([...w.seats, late]);
  assert.deepEqual([w.censusAt(c.tip).entries.filter((e) => e.hold).length, w.rows(late)], [0, [[first.txid, 110, RID]]], 'a seat with a new store reads it too, though no entry of the census shows it');
  for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, 110, RID]]);
  assert.ok(!w.logs.some((l) => /has no row any more/.test(l)), 'and no seat drops the row it had');
});

test('a fee coin too old to read without a transaction index stops no round: its amount is read off the start\'s own block, and where that cannot be had the start has its row all the same', async () => {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), [bare, undo, indexed] = [person(1), person(2), person(3)];
  c.mine(bond.made, first.coin); c.skip(113); c.mine(first);                // the coin is 13 blocks below its start
  const w = seatsOn(c, [bond], { seats: [bare, undo, indexed] }), rate = (p) => w.db(p).prepare('SELECT rate, round_id FROM slash_holds WHERE start = ?').get(first.txid);
  c.noIndex = true;
  await w.pass([bare]);
  await w.run(bare).lacksStart(90, 114);          // a round of that time asks
  for (let i = 0; i < 2; i++) await w.pass([bare]);
  assert.deepEqual({ ...rate(bare) }, { rate: null, round_id: RID }, 'neither read: the row is there, of its round, without the fee rate');
  assert.equal(await w.run(bare).lacksStart(90, 114), null, 'so no round of its time waits for it');
  assert.equal(w.logs.filter((l) => /cannot read what its fee input spent/.test(l)).length, 1, 'said once');
  c.undo = true;
  await w.pass([undo]);
  await w.pass([bare]);
  c.noIndex = false; c.undo = false;
  await w.pass([indexed]);
  assert.ok(Number.isInteger(rate(indexed).rate) && rate(indexed).rate > 0);
  assert.deepEqual([rate(undo).rate, rate(bare).rate], [rate(indexed).rate, rate(indexed).rate], 'off the block\'s own record the same rate as off the coin\'s transaction, and the seat that had none reads it at its next pass');
});

test('the started bonds of a census are read behind the scan of the census keys: no census of a block the scan has not reached, and none while it has read nothing', async () => {
  const reads = [], read = async (h) => { reads.push(h); return [h]; };
  let to = null;
  const at = whereScanned(() => to, read);
  assert.equal(await at(1), null, 'nothing scanned yet');
  to = 109;
  assert.deepEqual([await at(110), await at(109), await at(5), reads], [null, [109], [5], [109, 5]]);
});

/** The starts module alone, beside a chain that is a list of { start, height } and a census that shows `shown` of them; `open()` what the tip's census says of the slashes still open. */
function lister({ chain, shown = chain, ended = [], open = null }) {
  const db = new DatabaseSync(':memory:'), listed = [], censuses = [], tips = [];
  db.exec('CREATE TABLE slash_holds (start TEXT PRIMARY KEY, height INTEGER); CREATE TABLE slash_ended (start TEXT PRIMARY KEY, height INTEGER)');
  const row = (table, s) => db.prepare(`INSERT INTO ${table} (start, height) VALUES (?, ?)`).run(s.start, s.height);
  ended.forEach((s) => row('slash_ended', s));
  const s = createSlashStarts({ db, tipHeight: async () => 0, txOut: async () => null, startsIn: async (from, to) => { listed.push([from, to]); return chain.filter((x) => x.height >= from && x.height <= to); },
    startedAt: async (h) => { censuses.push(h); return shown.filter((x) => x.height === h).map((x) => ({ advert: {}, hold: { txid: toHex(fromHex(x.start).reverse()), height: h } })); },
    spentAtTip: open && (async () => { tips.push(tips.length); return open(); }),
    readStart: async (e) => { row('slash_holds', { start: toHex(fromHex(e.hold.txid).reverse()), height: e.hold.height }); } });
  return { ...s, listed, censuses, tips, held: () => db.prepare('SELECT start FROM slash_holds ORDER BY height').all().map((r) => r.start) };
}
const at = (i, height) => ({ start: toHex(taggedHash('ARENA/test/Start', Uint8Array.of(i & 255, i >> 8))), height });

test('a long range is listed 288 blocks at a read, from the tip down; a thousand made-up starts in one block cost one census; an ended start costs none; a lower block asked about later is listed too', async () => {
  const S = at(1, 110), over = at(2, 120), T = at(3, 997), fakes = range(1000).map((i) => at(10 + i, 150)), nine = range(9).map((i) => at(2000 + i, 400 + i));
  const s = lister({ chain: [S, over, ...fakes, ...nine, T], shown: [S, over, ...nine, T], ended: [over] });
  assert.match(await s.lacksStart(100, 997), /has not read its own chain for the slash starts of blocks 100 to 997 yet/);
  await s.readMissed(1000);
  assert.deepEqual([s.listed, s.censuses, s.held().length], [[[707, 994], [419, 706], [131, 418], [100, 130]], [150, ...range(7).map((i) => 400 + i)], 7], 'eight censuses a pass, in the order found');
  assert.match(await s.lacksStart(100, 997), /the slash start [0-9a-f]{16} of block 407 is not read here yet/);
  assert.equal(await s.lacksStart(390, 406), null, 'what is read is enough for a round of those blocks');
  await s.readMissed(1000);
  assert.deepEqual([await s.lacksStart(100, 997), s.held().length, s.censuses.slice(8)], [null, 11, [407, 408, 110, 997]], 'the one of block 997 was found at the asking, in the last blocks');
  assert.match(await s.lacksStart(50, 997), /blocks 50 to 997 yet/);
  await s.readMissed(1000);
  assert.deepEqual([await s.lacksStart(50, 997), s.listed.at(-1)], [null, [995, 997]]);
  assert.ok(s.listed.some(([from, to]) => from === 50 && to === 99));
});

test('a block less than 6 deep is listed at each asking and never remembered, also when a round of lower blocks asks first', async () => {
  const S = at(1, 110), shallow = at(2, 996), chain = [S, shallow], s = lister({ chain });
  assert.match(await s.lacksStart(100, 110), /of block 110 is not read here yet/);
  await s.readMissed(1000);
  assert.deepEqual(s.listed, [[100, 110], [707, 994], [419, 706], [131, 418], [100, 130]], 'the lower round asked first, and nothing above 6 below the tip is remembered for it');
  assert.match(await s.lacksStart(100, 997), /of block 996 is not read here yet/);
  chain.pop();                                    // another block 996 takes its place, without that start
  await s.readMissed(1000);
  assert.deepEqual([await s.lacksStart(100, 997), s.listed.slice(5), s.held().length], [null, [[995, 997], [995, 997]], 1], 'read again at the asking: the start that is gone stops nothing');
  await s.readMissed(1003);
  const reads = s.listed.length;
  assert.deepEqual([await s.lacksStart(100, 997), s.listed.at(-1), s.listed.length], [null, [995, 997], reads], 'and once 6 deep the blocks are remembered');
});

test('the tip\'s census is asked for its open slashes once at a tip; one it cannot say is asked again; a start with a row or an end costs no census, and one its block\'s census does not show costs one', async () => {
  const S = at(1, 110), ended = at(2, 120), not = at(3, 130), T = at(4, 140), said = { open: [S, ended, not] };
  const s = lister({ chain: [], shown: [S, T, { ...not, height: 131 }], ended: [ended], open: () => { if (said.open instanceof Error) throw said.open; return said.open; } });
  for (let i = 0; i < 3; i++) await s.readMissed(1000);
  assert.deepEqual([s.held(), s.censuses, s.tips.length, s.listed], [[S.start], [110, 130], 1, []], 'three passes at one tip: one asking, and a census for each named block it had no row or end of');
  for (const tip of [1001, 1002]) await s.readMissed(tip);
  assert.deepEqual([s.censuses, s.tips.length], [[110, 130], 3], 'named again at each tip: no census more, also for the start that started no bond there');
  said.open = [S, { ...not, height: 131 }];
  await s.readMissed(1003);
  assert.deepEqual([s.held(), s.censuses], [[S.start, not.start], [110, 130, 131]], 'named in another block, it is read there');
  for (const none of [null, new Error('the census does not read')]) {
    said.open = none;
    for (let i = 0; i < 2; i++) await s.readMissed(1004);
  }
  assert.equal(s.tips.length, 8, 'a census that does not say is asked at every pass');
  said.open = [T];
  await s.readMissed(1004);
  assert.deepEqual([s.held(), s.tips.length], [[S.start, not.start, T.start], 9], 'and at that same tip the start is read once it does say');
});

test('what a block\'s census does not show is remembered only once that block is 6 deep: a start named on one branch, its block read on another, is read when the chain is back', async () => {
  for (const [tip, read] of [[113, true], [1000, false]]) {
    const T = at(1, 110), shown = [T];
    let asked = 0;
    const s = lister({ chain: [], shown, open: () => { if (!asked++) shown.length = 0; return [T]; } });   // the first time, the chain moves between the tip's census and the block's
    await s.readMissed(tip);
    assert.deepEqual([s.held(), s.censuses], [[], [110]], 'the other branch\'s block 110 has no such start');
    shown.push(T);
    await s.readMissed(tip + 1);
    assert.deepEqual([s.held(), s.censuses], read ? [[T.start], [110, 110]] : [[], [110]], `at tip ${tip}: ${read ? 'a reorg can still bring it back, so it is asked again' : 'six deep is final, as for every other read of a slash'}`);
  }
});

test('whole blocks are read for a start by its leaf: the start and what has its shape, nothing else', () => {
  const bond = bondOf(1), start = bond.startBy(1), forged = txOf([[toHex(b32(0xef)), 0]], [{ value: 1n, script: p2tr(0x75) }], [[new Uint8Array(64), slashStartLeaf(person(66).key, census.key), new Uint8Array(33)]]);
  const untaproot = txOf([[toHex(b32(0xe1)), 0]], [{ value: 1n, script: fromHex(`0014${'11'.repeat(20)}`) }], [[new Uint8Array(64), slashStartLeaf(person(66).key, census.key), new Uint8Array(33)]]);
  const noLeaf = txOf([[toHex(b32(0xe2)), 0]], [{ value: 1n, script: p2tr(0x75) }], [[new Uint8Array(64), new Uint8Array(68).fill(68), new Uint8Array(33)]]);
  // the leaf anywhere but before the control block is no script that ran: no start, and no census is read for it. The annex is left aside as the census leaves it
  const elsewhere = txOf([[toHex(b32(0xe3)), 0]], [{ value: 1n, script: p2tr(0x75) }], [[slashStartLeaf(person(66).key, census.key), new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]]);
  const annexed = txOf([[toHex(b32(0xe4)), 0]], [{ value: 1n, script: p2tr(0x75) }], [[new Uint8Array(64), slashStartLeaf(person(66).key, census.key), new Uint8Array(33), Uint8Array.of(0x50, 1)]]);
  const txs = [bond.made, start.coin, start, spendHold(start), forged, untaproot, noLeaf, elsewhere, annexed].map((t, i) => ({ height: 200 + i, raw: t.raw }));
  assert.deepEqual(startsAmong(txs), [{ start: start.txid, height: 202 }, { start: forged.txid, height: 204 }, { start: annexed.txid, height: 208 }]);
});

// ---- UNTIL WHEN (slash-keep.js; the closings' own moments: slash-held-run.test.js) ----
test('the rule of each kind, from what the chain says of the round\'s bonds', () => {
  const DAY31 = 31 * 86400, h = (closed, emptied, spentSec, closing = false) => ({ closed, emptied, spentSec, closing }), open = h(0, 0, 100), closed = h(1, 0, 100, true), over = h(1, 1, 100, true), unspent = h(0, 0, null), returned = h(1, 1, 100);
  for (const [round, transcripts, entryProofs, start] of [[[open], true, true, true], [[closed], false, false, true], [[over], false, false, false], [[over, unspent], true, false, true], [[over, closed], false, false, true],
    [[returned], false, true, false], [[returned, over], false, false, false]]) {
    assert.deepEqual([keptUntil.transcripts(round), keptUntil.entryProofs(round), keptUntil.start(round[0], round, 100 + DAY31 + 1)], [transcripts, entryProofs, start]);
  }
  assert.deepEqual([keptUntil.start(over, [over], 100 + DAY31), keptUntil.start(over, [over], 100 + DAY31 + 1)], [true, false]);
});

const blob = (n) => Buffer.alloc(32, n), NOW = 1000;
/** A seat's store of the slashed round past its claim window: entry 1 has three signatures, 2 three and five FINALs, 3 two signatures, 4 a signature and two re-runs. Round 9 has no slash. */
function slashedStore() {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), db = openStore(':memory:'), p = person(1);
  c.mine(bond.made, first.coin); c.skip(109); c.mine(first);
  const w = seatsOn(c, [bond], { seats: [p], store: () => db });
  const rounds = [[Buffer.from(ROUND), [1, 2, 3, 4]], [blob(9), [5]]], signed = { 1: 3, 2: 3, 3: 2, 4: 1, 5: 3 };
  for (const [rid, entries] of rounds) {
    db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(rid, Buffer.from([1]));
    for (const n of entries) {
      db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(blob(n), rid, Buffer.from([n]));
      db.prepare('INSERT INTO lag_refused_marks (checkpoint_id, round_id, refused_ms, entry_id, tick) VALUES (?, ?, 0, ?, 1)').run(blob(200 + n), rid, blob(n));
      for (const t of range(3)) db.prepare('INSERT INTO ticks (round_id, entry_id, tick, words) VALUES (?, ?, ?, ?)').run(rid, blob(n), t, Buffer.from([t]));
      for (const k of range(signed[n])) db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, 0)').run(rid, blob(n), blob(60 + k), blob(70 + k), Buffer.from([0]));
      const relayed = Buffer.concat([Buffer.from([9, 0, 1]), rid, Buffer.alloc(40, n)]);
      db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, entry_id, round_id) VALUES (?, ?, 0, ?, ?)').run(blob(100 + n), relayed, blob(n), rid);
    }
  }
  for (const k of range(5)) db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, 0)').run(Buffer.from(ROUND), blob(2), blob(80), blob(60 + k), Buffer.from([0]));
  for (const k of range(2)) db.prepare('INSERT INTO reruns (round_id, entry_id, signer_node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, 0)').run(Buffer.from(ROUND), blob(4), blob(60 + k), Buffer.from([0]));
  for (const id of [Buffer.from(bond.proofId), blob(111)]) db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, round_id) VALUES (?, ?, 0, ?)').run(id, Buffer.from([1, 2, 3]), Buffer.from(ROUND));
  const prune = () => { const r = pruneTranscripts({ db, nowMs: NOW, keptUntil: () => NOW }); pruneRelayed({ db, nowMs: NOW, keptUntil: () => NOW }); return r; };
  const left = () => ({ runs: db.prepare('SELECT DISTINCT entry_id FROM ticks ORDER BY entry_id').all().map((r) => r.entry_id[0]), marks: db.prepare('SELECT COUNT(*) AS n FROM lag_refused_marks').get().n,
    copies: db.prepare('SELECT hash FROM relayed WHERE entry_id IS NOT NULL ORDER BY hash').all().map((r) => r.hash[0] - 100), proofs: db.prepare('SELECT hash FROM relayed WHERE entry_id IS NULL').all().map((r) => toHex(new Uint8Array(r.hash))) });
  return { db, w, p, bond, prune, left };
}

test('§34\'s exception: past the claim window the runs stay that three seats signed and no five FINALs name, from the fraud proof read until the round\'s last escrow is closed', async () => {
  const { db, w, p, bond, prune, left } = slashedStore();
  await w.pass();
  assert.deepEqual(w.rows(p).map((r) => r[2]), [RID]);
  prune();
  assert.deepEqual(left(), { runs: [1, 4], marks: 2, copies: [1, 4], proofs: [toHex(bond.proofId)] });
  assert.deepEqual(prune(), { pruned: [], kept: 1, rows: 0 }, 'the next one has nothing to delete and says so');
  db.exec('UPDATE slash_holds SET closed = 1, emptied = 0');
  prune();
  assert.deepEqual(left(), { runs: [], marks: 0, copies: [], proofs: [toHex(bond.proofId)] }, 'closed: the fraud proof stays with its start row');
  const over = 'INSERT INTO slash_ended (start, height, round_id, proof_id, node) SELECT start, height, round_id, proof_id, node FROM slash_holds';
  db.exec(`${over}; DELETE FROM slash_holds`);
  prune();
  assert.deepEqual(left().proofs, [toHex(bond.proofId)], 'and when that has gone: a seat with a new store reads the round with it');
  db.exec('DELETE FROM slash_ended');
  prune();
  assert.deepEqual(left().proofs, []);
});

test('ruling B: whatever a seat prunes, and however long after, the entries of a round and what was signed for them stay, and so do the bytes it was handed', async () => {
  const { db, w, prune } = slashedStore(), counts = () => KEPT_FOR_GOOD.map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  await w.pass();
  assert.equal(slashEntryBytes(db).keep(RID, { entryId: b32(1), runId: b32(80), entry: Uint8Array.of(1), result: Uint8Array.of(0) }), true);
  const all = counts(), later = NOW + 100 * 365 * 86400000;
  assert.ok(all.every((n) => n > 0), `${all}`);
  const everyPrune = () => { prune(); pruneRelayed({ db, nowMs: later, keptUntil: () => NOW }); return pruneUnusedRounds({ db, nowMs: later, goesAt: () => 0 }); };
  assert.equal(everyPrune().deleted, 0, 'both rounds have entries');
  db.exec('UPDATE slash_holds SET closed = 1, emptied = 1');
  everyPrune();
  db.exec('DELETE FROM slash_holds');             // the slash itself is long over
  assert.equal(everyPrune().deleted, 0);
  await w.pass();
  assert.deepEqual(counts(), all);
  // AND NO OTHER CODE OF THE SEAT DOES: a delete added anywhere is read here
  const src = new URL('../src/', import.meta.url), files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js'));
  const deletes = new RegExp(`(DELETE\\s+FROM|DROP\\s+TABLE(\\s+IF\\s+EXISTS)?|REPLACE\\s+INTO)\\s+(main\\.)?(${KEPT_FOR_GOOD.join('|')})\\b`, 'i');
  assert.ok(files.length > 100 && deletes.test('DELETE FROM entries WHERE 1'));
  assert.deepEqual(files.filter((f) => deletes.test(readFileSync(new URL(f, src), 'utf8'))), []);
});

test('a store without a slash is pruned as before, also one that has no table of slashes', async () => {
  for (const noTable of [false, true]) {
    const { db, w, prune, left } = slashedStore();
    if (noTable) db.exec('DROP TABLE slash_holds'); else assert.equal(w.db(w.seats[0]).prepare('SELECT COUNT(*) AS n FROM slash_holds').get().n, 0);
    prune();
    assert.deepEqual(left(), { runs: [], marks: 0, copies: [], proofs: [] });
  }
});

test('what the first 32 seats keep back, the next 32 are asked for', async () => {
  const ask = askInTurn(32), seats = range(50), asked = [];
  const from40 = async (k) => { asked.push(k); if (k === 3) throw new Error('no answer'); return k === 40 ? 'the proof' : null; };
  assert.equal(await ask(seats, from40), null);
  assert.deepEqual(asked, range(32));
  assert.equal(await ask(seats, from40), 'the proof');
  assert.deepEqual(asked.slice(32), range(9).map((i) => 32 + i));
  assert.equal(await askInTurn(32)([], from40), null);
});
