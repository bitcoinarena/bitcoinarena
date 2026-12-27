// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4063: A POSTED SERIES HELD A SEAT'S LOOP ~2 MIN. Measured 2026-12-02 on the live testnet4 seats (pin 0646119ea): every POST /series
// of the next day's grids checks the series' bond_min against the census at seven heights (server.js bondMinFloorFor), and every census
// read the whole ~8,300-block view again - every transaction parsed and hashed in newestUpdates, every block's merkle tree hashed in
// chainViewOf, chainFactsAt's maps built twice, every bond body's signature verified. 1.3 s a census on a laptop, ~115 s of processor a
// posting on a seat host seat; /roles 3-7 s or no answer, the watcher at 8 of 14 seats.
// SAFE: what each block carries is read once (kept with the block), the chain facts are one index extended as the chain grows, a signature
// is checked once, and a view's blocks are read ahead in slices - so after the read-ahead no census of the view holds the loop 200 ms, and
// the census of one more block costs about what one block holds. What a census answers is unchanged (the same census at every height,
// a spend below or above it, asked in any order).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as roster from '../src/roster.js';
import { censusOfView } from '../src/roster.js';
import { PROTOCOL_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { advertId, encodeAdvert, joinSignedAdvert } from '../../arena-protocol/src/advert.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { keyFor, bondFor } from './curve.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const BLOCKS = 1600, PER_BLOCK = 25, BOND_EVERY = 80, FIRST = 500000;
const b32 = (n) => new Uint8Array(32).fill(n);
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [PROTOCOL_VERSION],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n) => {
  const advert = advertFor(n);
  const signature = schnorr.sign(advertId(advert), new Uint8Array(32).fill(n));
  return bondTransaction(advert, { signature, previousTxid: b32(0xa0 + (n % 16)), previousVout: n, value: 60000, outputKey: bondFor(keyFor(n)) });
};
// a spend of a bond: one input naming it, one output nowhere near the marker
const spendOf = (txid, vout) => Uint8Array.from([1, 0, 0, 0, 1, ...txid, vout, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 1, ...new Uint8Array(8).fill(1), 1, 0x51, 0, 0, 0, 0]);

// filler: transactions that carry a body and pay no marker, each its own txid - what a census reads past on testnet4
const fillerAdvert = advertFor(0x7e);
const fillerBody = joinSignedAdvert(encodeAdvert(fillerAdvert), new Uint8Array(64));
const fillerCommit = advertId(fillerAdvert);
const filler = (i, j) => {
  const prev = new Uint8Array(32); new DataView(prev.buffer).setUint32(0, i); new DataView(prev.buffer).setUint32(4, j);
  return bondTransaction(fillerAdvert, { marker: false, body: fillerBody, commitment: fillerCommit, previousTxid: prev, value: 1000 + j });
};

const bonds = [];
const SPENT_NODE = 0x21, SPEND_AT = FIRST + 1200;
const plan = [];
for (let i = 0; i < BLOCKS; i++) {
  const txs = [];
  for (let j = 0; j < PER_BLOCK; j++) txs.push(filler(i, j));
  if (i % BOND_EVERY === 0 && i < BLOCKS - 200) { const n = 0x21 + i / BOND_EVERY; const raw = bondOf(n); bonds.push({ n, txid: parseTransaction(raw).txid, height: FIRST + i }); txs.push(raw); }
  if (FIRST + i === SPEND_AT) txs.push(spendOf(bonds.find((b) => b.n === SPENT_NODE).txid, 0));
  plan.push({ transactions: txs });
}
const chain = chainOf(plan, FIRST);
// WHAT COSTS IS COUNTED, NOT TIMED (kanban #7568): the transactions of every walk over a block's list, and the most between two turns of the
// loop. Asking a list for one place is no walk: so tx.js keptForBlock looks whether a list is still the one it read, and parses nothing
const WALKS = new Set(['map', 'forEach', Symbol.iterator]);
let taken = 0, inTurn = 0, mostATurn = 0;
const counted = (list) => new Proxy(list, { get(l, k) {
  if (!WALKS.has(k)) return l[k];
  if (!inTurn) setImmediate(() => { mostATurn = Math.max(mostATurn, inTurn); inTurn = 0; });
  taken += l.length; inTurn += l.length;
  return l[k].bind(l);
} });
for (const b of chain.blocks) b.transactions = counted(b.transactions);
const TXS = chain.blocks.reduce((n, b) => n + b.transactions.length, 0);
const viewTo = (h) => ({ firstHeight: FIRST, blocks: chain.blocks.slice(0, h - FIRST + 1) });   // the same block objects, as the block cache shares them
const contractAt = (h) => ({ censusHeight: h, censusConfirmations: 6, bondMinSats: 0n, protocolVersion: PROTOCOL_VERSION, networkId: NETWORK_ID_REGTEST });
const TIP = FIRST + BLOCKS - 1;
const rep = (k, v) => (v instanceof Uint8Array ? toHex(v) : typeof v === 'bigint' ? `${v}n` : v);

const takenBy = (f) => { const before = taken; const out = f(); return { took: taken - before, out }; };

test('kanban #4063: a series posting\'s seven censuses and the next block\'s read no block again', async () => {
  const view = viewTo(TIP);
  console.log(`  view: ${BLOCKS} blocks, ${TXS} transactions, ${bonds.length} bonds`);
  // the view read ahead as main.js does after reading it (none on the base: its first census reads it all at once)
  const warm = typeof roster.warmCensusView === 'function' ? roster.warmCensusView : null;
  if (warm) {
    await warm(view, 'regtest');
    await new Promise((r) => setImmediate(r));
    console.log(`  read ahead: ${taken} transactions taken, at most ${mostATurn} in one turn`);
    assert.ok(taken >= TXS, 'every transaction is read, and counted');
    assert.ok(mostATurn < taken / 4, `reading the view ahead took ${mostATurn} of ${taken} transactions without giving the loop back`);
  }
  // server.js bondMinFloorFor: seven heights, 24 blocks apart, the series' census height last
  const H = TIP - 8, heights = [];
  for (let h = H - 144; h < H; h += 24) heights.push(h);
  heights.push(H);
  // a census reads the blocks that carry a bond once more (their txid index), never the rest of the view
  const took = [], BOND_BLOCKS = 2 * bonds.length * (PER_BLOCK + 2);
  for (const h of heights) {
    const { took: n, out } = takenBy(() => censusOfView(view, contractAt(h)));
    assert.equal(out.ok, true, out.why);
    took.push(n);
    await new Promise((r) => setImmediate(r));
  }
  console.log(`  seven censuses: ${took.join(' / ')} transactions taken`);
  assert.ok(Math.max(...took) <= BOND_BLOCKS, `a census of a view read ahead took ${Math.max(...took)} transactions out of its blocks again (${took.join(', ')})`);
  // ONE MORE BLOCK: a view one block longer (the same block objects and the new one), and the census at the new height
  const next = viewTo(TIP);
  const shorter = viewTo(TIP - 1);
  censusOfView(shorter, contractAt(TIP - 7));
  const { took: more } = takenBy(() => censusOfView(next, contractAt(TIP - 6)));
  console.log(`  the census one block later: ${more} transactions taken`);
  assert.ok(more <= BOND_BLOCKS, `the census of one more block took ${more} transactions out of the view's blocks`);
});

test('kanban #4063: the census is the same whichever order the heights are asked in, and a spend counts only from its block', () => {
  const view = viewTo(TIP);
  // a fresh copy of every block's list: nothing read before is reused, as the census read it before #4063
  const fresh = () => ({ firstHeight: FIRST, blocks: chain.blocks.map((b) => ({ header: b.header, transactions: b.transactions.slice() })) });
  const heights = [TIP - 8, SPEND_AT - 1, SPEND_AT, FIRST + 700, TIP - 300, SPEND_AT + 1, FIRST + 100];
  for (const h of heights) {
    const kept = censusOfView(view, contractAt(h));
    const read = censusOfView(fresh(), contractAt(h));
    assert.equal(JSON.stringify(kept, rep), JSON.stringify(read, rep), `the census at ${h} differs from a fresh read`);
    const spentHere = (kept.excluded || []).find((e) => toHex(e.pubkey) === toHex(keyFor(SPENT_NODE)));
    const inHere = (kept.entries || []).some((e) => toHex(e.pubkey) === toHex(keyFor(SPENT_NODE)));
    if (h >= SPEND_AT) {
      assert.ok(!inHere, `the bond spent at ${SPEND_AT} is still in the census at ${h}`);
      assert.match(spentHere ? spentHere.why : '', /spent/, `the bond spent at ${SPEND_AT} is not excluded as spent at ${h}`);
    } else if (h >= FIRST + 6) assert.ok(inHere, `the bond spent at ${SPEND_AT} is not in the census at ${h}`);
  }
});

// kanban #5527: every kept view wrapped each of its blocks in an object of its own for the chain facts (~10,700 blocks a view, up to 512 views,
// ~200 MB of identical wrappers on a testnet4 seat copy); a block object's wrapper is now one, shared by every view that holds the block
test('views holding the same block objects share one wrapper per block, and the census reads stay the same (kanban #5527)', async () => {
  const { warmWrapOf, censusReadsStep } = await import('../../arena-protocol/src/census.js');
  const b = { transactions: [] }, c = { transactions: [] };
  assert.equal(warmWrapOf(b, 7), warmWrapOf(b, 7), 'one block wrapped twice');
  assert.deepEqual(warmWrapOf(c, 8), { height: 8, transactions: c.transactions });
  assert.notEqual(warmWrapOf(b, 9), undefined);
  assert.equal(warmWrapOf(b, 9).height, 9, 'a wrapper names the height it is asked at');
  const blocks = [{ transactions: [] }, { transactions: [] }, { transactions: [] }];
  const v1 = { firstHeight: 100, blocks }, v2 = { firstHeight: 100, blocks: blocks.slice(0, 2) };
  assert.equal(censusReadsStep(v1, 'regtest', 0, 1000), 3);
  assert.equal(censusReadsStep(v2, 'regtest', 0, 1000), 2);
  assert.equal(warmWrapOf(blocks[1], 101), warmWrapOf(blocks[1], 101));
});

// kanban #5527: the census warm-up's per-block readings (merkle root, bond candidates, chain facts) are kept per block, so the transactions
// they read are parsed without keeping each parse; a spend's transaction is parsed again (kept) only when a census asks for it
test('the census per-block readings do not keep a parse of every transaction (kanban #5527)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../arena-protocol/src/census.js', import.meta.url), 'utf8');
  assert.match(src, /const ids = txs\.map\(\(raw\) => parsedOnce\(raw\)\.txid\)/, 'the merkle root reads one-off parses');
  assert.match(src, /state\.spentIn\.set\(key, raw\)/, 'the chain facts keep the raw of a spend, not its parse');
  assert.match(src, /tx: parsedTx\(state\.spentIn\.get\(key\)\)/, 'a spend asked for is parsed (kept) when read');
});

// kanban #5530: a seat keeps up to 512 views of the same blocks, one per round's committee time, and each was read ahead from its first block
// again: ~11,000 blocks whose readings were already kept with them. Only the blocks after those of a chain already read ahead are read now.
const readAhead = (view, opts) => roster.warmCensusView(view, 'regtest', opts);
const freshOf = (view) => ({ firstHeight: view.firstHeight, blocks: view.blocks.map((b) => ({ header: b.header, transactions: b.transactions.slice() })) });
/** Three other chains read ahead: the facts index keeps three (census.js FACTS_LINEAGES), so this chain's is let go. */
const loseTheFacts = async () => { for (const first of [1, 2, 3]) await readAhead(chainOf([{ transactions: [filler(9000 + first, 0)] }], first)); };

test('a view of a chain already read ahead reads none of its blocks again; one a block longer reads that block (kanban #5530)', async () => {
  let reads = 0;
  const blocks = chain.blocks.map((b) => { const transactions = b.transactions.slice(); return { header: b.header, get transactions() { reads++; return transactions; } }; });
  const held = blocks.slice(0, BLOCKS - 1);         // what is read ahead is remembered while a view holds the list
  await readAhead({ firstHeight: FIRST, blocks: held });
  assert.ok(reads >= BLOCKS - 1, 'the first view reads every block');
  reads = 0;
  for (let i = 0; i < 50; i++) await readAhead({ firstHeight: FIRST, blocks: blocks.slice(0, BLOCKS - 1 - (i % 20)) });
  assert.equal(held.length, BLOCKS - 1);
  assert.ok(reads < BLOCKS, `${reads} block reads for fifty views of blocks already read ahead`);
  reads = 0;
  await readAhead({ firstHeight: FIRST, blocks });
  assert.equal(held.length, BLOCKS - 1);
  // the longer list's wrappers read each block once; its readings are asked of the new block alone
  assert.ok(reads < BLOCKS * 1.5, `${reads} block reads for one new block`);
});

test('the census of a view read ahead this way is the census of blocks nobody read before (kanban #5530)', async () => {
  const same = (view, h, says) => assert.equal(JSON.stringify(censusOfView(view, contractAt(h)), rep), JSON.stringify(censusOfView(freshOf(view), contractAt(h)), rep), says);
  await readAhead(viewTo(TIP));
  for (const top of [TIP - 1, SPEND_AT, SPEND_AT - 1, FIRST + 900, TIP]) { const view = viewTo(top); await readAhead(view); same(view, top - 3, `a view up to ${top}`); }
  // another branch from below the spend: it is not on it, and a later bond is spent instead
  const FORK = SPEND_AT - FIRST - 5, late = bonds.find((b) => b.n === SPENT_NODE + 1);
  const branch = chainOf(plan.map((p, i) => (i < FORK ? p : { transactions: [filler(20000 + i, 0), ...(i === FORK + 3 ? [spendOf(late.txid, 0)] : [])] })), FIRST);
  const other = { firstHeight: FIRST, blocks: [...chain.blocks.slice(0, FORK), ...branch.blocks.slice(FORK)] };
  await readAhead(other);
  same(other, TIP - 8, 'after a reorganisation');
  assert.notEqual(JSON.stringify(censusOfView(other, contractAt(TIP - 8)), rep), JSON.stringify(censusOfView(viewTo(TIP), contractAt(TIP - 8)), rep), 'the branches differ');
  const back = viewTo(TIP); await readAhead(back); same(back, TIP - 8, 'and back');
  // a read-ahead still under way, and one of blocks read from bitcoind again (other objects of the same blocks)
  const again = freshOf(viewTo(TIP)), running = readAhead(again, { sliceMs: 0 });
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  const short = { firstHeight: FIRST, blocks: again.blocks.slice(0, 1400) };
  await readAhead(short); same(short, FIRST + 1390, 'beside a read-ahead still under way');
  await running;
  const mixed = { firstHeight: FIRST, blocks: chain.blocks.map((b, i) => (i < 300 ? again.blocks[i] : b)) };
  await readAhead(mixed); same(mixed, TIP - 8, 'some blocks read again');
  await loseTheFacts();
  const after = viewTo(TIP); await readAhead(after); same(after, TIP - 8, 'the chain facts let go since');
  // a block that does not parse is said by every census that reads it, and by none below it
  const bad = { firstHeight: FIRST, blocks: chain.blocks.map((b, i) => (i === 1500 ? { header: b.header, transactions: [Uint8Array.of(1, 2, 3)] } : b)) };
  for (let i = 0; i < 2; i++) { await readAhead(bad); assert.match(censusOfView(bad, contractAt(TIP - 8)).why, /not a transaction/); }
  const below = { firstHeight: FIRST, blocks: bad.blocks.slice(0, 1500) };
  await readAhead(below); same(below, FIRST + 1490, 'below the block that does not parse');
});

test('a view with a block that does not parse is not read on past it (kanban #5530)', async () => {
  let reads = 0;
  const broken = [Uint8Array.of(1, 2, 3)];
  const blocks = chain.blocks.map((b, i) => (i === 600 ? { header: b.header, transactions: broken }
    : i > 600 ? { header: b.header, get transactions() { reads++; return b.transactions; } } : b));
  await readAhead({ firstHeight: FIRST, blocks });
  await loseTheFacts();
  reads = 0;
  await readAhead({ firstHeight: FIRST, blocks });
  assert.ok(reads <= 1, `${reads} blocks after it were read`);
});

test('chain facts let go are read again in parts, the loop given back between them (kanban #5530)', async () => {
  const view = viewTo(TIP);
  await readAhead(view);
  await loseTheFacts();
  let turns = 0, on = true;
  const tick = () => { if (on) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  await readAhead(view, { sliceMs: 0 });
  on = false;
  assert.ok(turns >= 3, `${turns} turns of the loop while ${BLOCKS} blocks' facts were read`);
});
