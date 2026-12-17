// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CENSUS KEY ON THE DAEMON (spec 5A.3B, kanban #972, #1041): the run on the chain's clock, its store and doors' checks, the anchor with its body in the witness, the forward scan.
// Real keygen and real transaction bytes; the chain and the wire between nodes are in memory. tools/census-key-regtest.mjs asks the same of real seats and a real bitcoind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan, censusKeyAnchorsInBlock } from '../src/census-key-chain.js';
import { censusKeyFailing, censusKeyFailingWarning } from '../../arena-protocol/src/census-key.js';
import { createCensusKeyRun, censusKeyPostOrder, censusKeySigners, CENSUS_KEY_POST_STEP, RESHARE_POST_STEP } from '../src/census-key-run.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { censusKeyCarrier, censusKeyAnchorSpend } from '../src/census-key-anchor.js';
import { censusKey0Shares, censusKeyAnchor, censusKeyBodyIn, censusKeyContract, censusKeyEnvelope, censusKeyRecordDue, censusKeyRecordId, censusKeyShares, censusHeightOfEpoch, decodeCensusKeyBody, encodeCensusKeyBody,
  encodeReshareList, reshareAnchor, reshareAnchorIn, reshareListIn, reshareReadyId, reshareWindow, standingKeysName } from '../../arena-protocol/src/census-key.js';
import { CENSUS_KEY_VERSION, BOND_SUM_VERSION } from '../../arena-protocol/src/constants.js';
import { lagrangeOf } from '../../arena-protocol/src/census-dkg.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { feldmanGroup } from '../src/curve.js';
import { CensusDkg } from '../src/dkg.js';
import { randomBytes } from 'node:crypto';
import { CENSUS_KEY_BOND_MIN, CENSUS_KEY_FIRST_HEIGHT, TESTNET4_CENSUS_KEY_FIRST_HEIGHT, censusKeyFirstHeight } from '../../arena-protocol/src/genesis.js';
import { decodeCensusDeal, joinSignedCensusDeal, splitSignedCensusDeal, censusDealId, encodeCensusDeal, censusRunId, founderRun } from '../../arena-protocol/src/census-dkg.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, WINDOW = clocksFor(NETWORK).clocks.foundingWindow, CONF = 1;
const NET = new Uint8Array(32).fill(9), EPOCH = 3, START = EPOCH * E, FIRST = START;
const BOND = CENSUS_KEY_BOND_MIN.regtest;
const verify = (s, d, k) => { try { return schnorr.verify(s, d, k); } catch { return false; } };
const hashOf = (h, branch = 'a') => `${branch}${String(h).padStart(63, '0')}`;

/** A block in Bitcoin's bytes: a header of zeros and the transactions. */
function blockOf(txs) {
  const parts = [new Uint8Array(80), Uint8Array.of(txs.length), ...txs];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const COINBASE = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');

function chain(tip = START) {
  const c = { tip, branch: 'a', mined: new Map(), mempool: [] };
  c.hashAt = (h) => (h <= c.tip ? hashOf(h, h >= (c.forkAt ?? Infinity) ? c.branch : 'a') : null);
  c.mine = (n = 1) => { for (let i = 0; i < n; i++) { c.tip += 1; c.mined.set(c.hashAt(c.tip), blockOf([COINBASE, ...c.mempool])); c.mempool = []; } };
  c.blockAt = (hash) => c.mined.get(hash) || blockOf([COINBASE]);
  return c;
}

const person = (i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, key: schnorr.getPublicKey(secret) }; };
const entriesOf = (nodes) => nodes.map((n, i) => ({ pubkey: n.key, bondSats: n.bond, txid: new Uint8Array(32).fill(i + 1), vout: 0, advert: { endpoint: `ws://n${i}`, ...(n.advert || {}) } }));

/** N nodes on one chain, their doors joined by a fetch in memory. */
function network(bonds, { c = chain(), down = [], canPay = () => true, entries = null, censusAt = null, censusKey0 = null, extraNamed = null } = {}) {
  const nodes = bonds.map((bond, i) => ({ ...person(i), bond, url: `http://n${i}` }));
  const list = entries || entriesOf(nodes);
  const read = (h) => (censusAt ? censusAt(h, list) : list);
  // the census' namedKeys: here every entry, and `extraNamed(h)` what a real one counts beyond its entries, a bond out of the census or a hold output
  const readNamed = (h) => {
    const out = { ...(extraNamed ? extraNamed(h) : {}) };
    for (const e of read(h)) if (e.advert.censusKey) { const k = toHex(e.advert.censusKey); out[k] = (out[k] || 0) + 1; }
    return out;
  };
  const byUrl = new Map();
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url), n = byUrl.get(`http://${u.host}`);
    if (!n || down.includes(n.index)) throw new Error('down');
    const say = (ok, body) => ({ ok, status: ok ? 200 : 409, json: async () => body, arrayBuffer: async () => body, text: async () => String(body) });
    if (opts.method === 'POST') {
      if (u.pathname === '/census-dkg/deal') { const t = await n.run.takeDeal(new Uint8Array(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/complaint') { const t = await n.run.takeComplaint(new Uint8Array(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/statement') { const t = n.run.takeStatement(JSON.parse(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/ready') { const t = n.run.takeReady(JSON.parse(opts.body)); return say(t.ok, t.why); }
    }
    if (u.pathname === '/census-dkg/ready') { const h = n.run.readyHeld(u.searchParams.get('key'), u.searchParams.get('run')); return say(!!h, h); }
    if (u.pathname === '/census-dkg/deal') { const w = n.run.dealWire(u.searchParams.get('run'), u.searchParams.get('dealer'), u.searchParams.get('twin')); return say(!!w, w && w.buffer.slice(w.byteOffset, w.byteOffset + w.length)); }
    if (u.pathname === '/census-dkg') { const h = n.run.heldOf(u.searchParams.get('run')); return say(!!h, h); }
    throw new Error(`no door ${url}`);
  };
  nodes.forEach((n, i) => {
    n.index = i;
    n.db = openStore(':memory:');
    n.store = new CensusKeyStore(n.db);
    n.posted = [];
    n.tried = [];                                   // every height this node's wallet was asked to post at, paid or not (kanban #1188)
    n.build = (extra = {}) => {
      n.scan = createCensusKeyScan({ store: n.store, network: NETWORK, networkId: NET, firstHeight: FIRST, foundingWindow: WINDOW, censusConfirmations: CONF, censusKey0, tipHeight: () => c.tip, blockHashAt: c.hashAt,
        blockAt: c.blockAt, censusEntriesAt: read, censusNamedAt: readNamed, verify });
      n.run = createCensusKeyRun({ store: n.store, network: NETWORK, networkId: NET, key: n.key, secret: n.secret, firstHeight: FIRST, foundingWindow: WINDOW, censusConfirmations: CONF,
        tipHeight: () => c.tip, blockHashAt: c.hashAt, censusEntriesAt: read, standing: n.scan.standing, scannedTo: n.scan.scannedTo, plan: n.scan.planAt, reshareList: n.scan.reshareList,
        generationOf: n.scan.generationOf, fetchFn, work: censusKeyWork,
        post: async ({ body, output }) => {
          n.tried.push(c.tip);
          if (!canPay(i)) return { ok: false, why: 'this wallet holds no confirmed coins' };
          const secret = new Uint8Array(32).fill(200), carrier = censusKeyCarrier(secret, body);
          const raw = censusKeyAnchorSpend({ carrier, secret, funding: { txid: '11'.repeat(32), vout: 0, value: 10000n }, output });
          n.posted.push(c.tip); c.mempool.push(raw);
          return { ok: true, txid: toHex(parseTransaction(raw).txid), vsize: 0 };
        }, ...extra });
    };
    n.build();
    byUrl.set(n.url, n);
  });
  for (const e of list) e.advert.endpoint = e.advert.endpoint.replace('ws://n', 'http://n');
  const live = () => nodes.filter((n) => !down.includes(n.index));
  const pass = async (rounds = 1) => { for (let i = 0; i < rounds; i++) for (const n of live()) { await n.scan.pass(); await n.run.pass(); } };
  const to = async (height) => { while (c.tip < height) { c.mine(); await pass(2); } };
  return { nodes, c, list, pass, to, live, fetchFn };
}
const bonds = (n) => Array.from({ length: n }, (_, i) => BigInt(1 + (i % 3)) * BOND);
const midpoint = START + Math.floor(WINDOW / 2);

function runOf(w) {
  const { holders, total, threshold } = censusKeyShares({ entries: w.list, network: NETWORK });
  const censusHeight = censusHeightOfEpoch(EPOCH, NETWORK, CONF);
  return { runId: censusRunId({ networkId: NET, epoch: EPOCH, censusHeight, holders, threshold }), networkId: NET, epoch: EPOCH, censusHeight, holders, total, threshold, needed: threshold };
}

// WF20 c0-seat-census #1: ONE BONDED HOLDER EQUIVOCATES ITS OWN CENSUS DEAL. It signs two different, each valid, deals for one run and hands deal A to some
// holders and deal B to the rest. keepDeal is INSERT OR IGNORE (first stands), pullDeals skips a dealer already held, and no door compares the deal ids peers hold,
// so honest holders reach the midpoint with different deal sets, sign different records, and no record reaches the threshold: the census key fails, every epoch,
// on the word of one seat. Two deals under one dealer's signature are a proof anyone can check: the safe behaviour names the dealer and the honest holders
// agree on a record without it.
test('audit-4656 (wf20-c0-1): one holder dealing two signed deals to two halves does not stop the census key', async () => {
  const w = network(Array.from({ length: 6 }, () => BOND));
  await w.pass(2);
  const evil = w.nodes[5];
  const id = fromHex(w.nodes[0].run.status().run.runId);
  assert.deepEqual(w.nodes.map((n) => n.store.dealers(id).length), [6, 6, 6, 6, 6, 6], 'all six deals everywhere');
  // the evil holder's second deal, signed by its own node key, given to nodes 3 and 4 in place of the first (as if it had pushed B to them first)
  const again = await censusKeyWork({ kind: 'deal', key: evil.key, secret: evil.secret, run: { ...runOf(w), runId: id } });
  assert.ok(again.ok);
  const other = decodeCensusDeal(again.bytes);
  const wireB = joinSignedCensusDeal(again.bytes, schnorr.sign(censusDealId(other), evil.secret));
  assert.notEqual(toHex(wireB), toHex(evil.store.dealOf(id, evil.key)), 'two different deals');
  for (const n of [w.nodes[3], w.nodes[4]]) n.db.prepare('UPDATE census_key_deals SET wire = ? WHERE dealer = ?').run(Buffer.from(wireB), Buffer.from(evil.key));
  await w.to(midpoint + 1);
  await w.pass(4);
  const honest = w.nodes.slice(0, 5).map((n) => n.run.status().run.state);
  console.log('records signed by honest holders:', honest.map((s) => (s.recordId || '').slice(0, 12)).join(' '), 'complete:', honest.map((s) => s.complete ?? null).join(' '));
  assert.ok(honest.every((s) => Number.isInteger(s.complete)), 'the five honest holders (threshold 5 of 6) make the key despite one equivocating dealer');
  // kanban #4656: every honest holder keeps the proof and names the dealer of two deals, and the set it signed leaves that dealer out
  for (const n of w.nodes.slice(0, 5)) assert.deepEqual(n.run.heldOf(toHex(id)).twins, [toHex(evil.key)], 'the proof is held and passed on');
});

// KANBAN #5207: dealOnce stored the signed deal (keepDeal, durable) and only then marked the run dealt (setState). A seat stopped between the two came back with the deal
// on its disk and the run not dealt, so its next pass signed a second, different deal and pushed it: peers then held two signed deals of one dealer and dropped it (#4656).
// The stop is injected right after keepDeal; the restart is a new run over the same store.
test('#5207 a holder stopped between storing its deal and marking it dealt pushes the stored deal after a restart, never a second one', async () => {
  const w = network(Array.from({ length: 3 }, () => BOND));
  const holder = w.nodes[2], said = [], pushed = [];
  const watched = async (url, opts = {}) => { if (opts.method === 'POST' && new URL(url).pathname === '/census-dkg/deal') pushed.push(toHex(opts.body)); return w.fetchFn(url, opts); };
  const build = (n) => n.build({ log: (m) => said.push(m), ...(n === holder ? { fetchFn: watched } : {}) });
  w.nodes.forEach(build);
  const keepDeal = holder.store.keepDeal.bind(holder.store);
  let stored = null;
  holder.store.keepDeal = (runId, dealer, wire, opts) => {
    const kept = keepDeal(runId, dealer, wire, opts);
    if (opts && opts.durable && !stored) { stored = toHex(wire); throw new Error('stopped after keepDeal'); }
    return kept;
  };
  for (const n of w.nodes.slice(0, 2)) { await n.scan.pass(); await n.run.pass(); }
  await holder.scan.pass();
  await assert.rejects(holder.run.pass(), /stopped after keepDeal/);
  const id = fromHex(w.nodes[0].run.status().run.runId);
  assert.equal(toHex(holder.store.dealOf(id, holder.key)), stored, 'the deal is on the disk');
  assert.equal(holder.store.runState(id).dealt, undefined, 'the run is not marked dealt');
  build(holder);                                    // the restart
  await w.pass(2);
  await w.to(midpoint + 1);
  await w.pass(4);
  const peers = w.nodes.slice(0, 2).map((n) => toHex(n.store.dealOf(id, holder.key)));
  const twins = w.nodes.map((n) => n.store.twinDealers(id));
  const states = w.nodes.map((n) => n.run.status().run.state);
  console.log('  MEASURED #5207:', JSON.stringify({ pushed: pushed.length, pushedStored: pushed.filter((p) => p === stored).length, peersHoldStored: peers.map((p) => p === stored),
    twins: twins.map((t) => t.length), twoDealsSaid: said.filter((m) => /signed two deals/.test(m)).length, complete: states.map((s) => s.complete ?? null) }));
  assert.ok(pushed.length > 0, 'the holder pushed its deal after the restart');
  assert.deepEqual(pushed.map((p) => p === stored), pushed.map(() => true), 'every deal the holder pushed is the stored one, byte for byte');
  assert.deepEqual(peers, [stored, stored], 'each peer holds the stored deal');
  assert.deepEqual(twins, [[], [], []], 'no node holds a proof that the holder dealt twice');
  assert.deepEqual(said.filter((m) => /signed two deals/.test(m)), [], 'no node says the holder signed two deals');
  assert.ok(states.every((s) => Number.isInteger(s.complete)), 'the key is made');
});
