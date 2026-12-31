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
    if (u.pathname === '/census-dkg/deal') { const w = n.run.dealWire(u.searchParams.get('run'), u.searchParams.get('dealer')); return say(!!w, w && w.buffer.slice(w.byteOffset, w.byteOffset + w.length)); }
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




// A RESHARE (kanban #1048 answer 1): the census changes under a key, and the chain decides the rest
const named = (key) => ({ bondScriptTemplateVersion: BOND_TEMPLATE_V3, censusKey: key });
function fourThenMoved(options = {}) {
  // 2 + 2 + 3 + 4 shares, threshold 8. Node 2 leaves the census: 8 of 11 held, under 80 %, still over the threshold. Node 4 comes in naming the key
  const shape = [2n, 2n, 3n, 4n, 3n].map((n) => n * BOND);
  const everyone = shape.map((bond, i) => ({ ...person(i), bond }));
  let key = null;
  const first = entriesOf(everyone.slice(0, 4));
  const w = network(shape, { ...options, entries: first, censusAt: (h) => {
    if (h < START + E - CONF || !key) return first;
    const later = entriesOf([0, 1, 3, 4].map((i) => ({ ...everyone[i], advert: i === 4 ? named(key) : {} })));
    for (const e of later) e.advert.endpoint = e.advert.endpoint.replace(/ws:\/\/n(\d)/, (_, x) => `http://n${[0, 1, 3, 4][Number(x)]}`);
    return later;
  } });
  w.setKey = (k) => { key = k; };
  return w;
}
const jump = async (w, height) => { w.c.tip = height - 1; w.c.mine(); await w.pass(4); };
async function firstKey(w) {
  await w.pass(2);
  await w.to(midpoint + 1);
  await w.pass(2);
  w.c.mine(); await w.pass(2);
  const key = w.live()[0].scan.standing()[0].publicKey;
  w.setKey(key);
  return key;
}
const resharedStart = START + E, rw = reshareWindow(EPOCH + 1, NETWORK, WINDOW);

// kanban #4684 (WF20 c0-seat-census #2): ONE OLD HOLDER SIGNS ReshareReady EVERY EPOCH AND NEVER DEALS. censusKeySigners puts the largest holders on the list first, so it is a dealer
// of every reshare run; a dealer that does not deal fails the run (each part is a Lagrange term over exactly that set), and namedIn() counts only bad deals (since
// ruling 21954 on #6273 there are no complaints), so the next list names it again. The key's census keeps moving away from it and the reshare never lands. The safe behaviour: a dealer on the list that
// dealt nothing is left off the next list where the others still cover the old threshold, as a named bad dealer is (#1050 reading 6).
test('wf20-c0-2: one old holder that says ready and withholds its reshare deal is left off the next list, and the reshare then lands', async () => {
  const down = [];
  const w = fourThenMoved({ down });
  const withholder = w.nodes[2], W = toHex(withholder.key);
  const key = await firstKey(w);
  const K = toHex(key), n0 = w.nodes[0];
  await jump(w, resharedStart);
  await w.pass(2);
  while (!w.c.mempool.some((t) => reshareAnchorIn(parseTransaction(t).outputs))) { assert.ok(w.c.tip < rw.midpoint); w.c.mine(); await w.pass(2); }
  down.push(2);                                       // it said ready; the list is on its way, and it withholds its deal
  w.c.mine(); await w.pass(2);
  assert.ok(n0.scan.reshareList(K, EPOCH + 1).present.includes(W), 'it said ready and the list names it a dealer');
  while (w.c.tip < rw.end + 1) { w.c.mine(); await w.pass(2); }
  await w.pass(2);
  console.log('first window reshare status:', JSON.stringify({ ...n0.run.status().reshare, list: undefined }), 'recent', JSON.stringify(n0.run.status().recent));
  assert.ok(n0.run.status().recent.some((x) => x.reshareOf && x.failed), 'the first run fails');
  assert.equal(n0.scan.generationOf(K).epoch, EPOCH);
  // THE NEXT WINDOW: it says ready again (it is up for that), and the others hold 2 + 2 + 4 = 8 of the old threshold of 8
  down.length = 0;
  const rw2 = reshareWindow(EPOCH + 2, NETWORK, WINDOW);
  await jump(w, resharedStart + E);
  await w.pass(2);
  while (!w.c.mempool.some((t) => reshareAnchorIn(parseTransaction(t).outputs))) { assert.ok(w.c.tip < rw2.midpoint); w.c.mine(); await w.pass(2); }
  down.push(2);                                       // it said ready again, and withholds again
  w.c.mine(); await w.pass(2);
  const list = n0.scan.reshareList(K, EPOCH + 2);
  console.log('epoch', EPOCH + 2, 'reshare list present:', list.present.map((k) => (k === W ? 'WITHHOLDER' : k.slice(0, 8))).join(' '));
  while (w.c.tip < rw2.end + 1) { w.c.mine(); await w.pass(2); }
  await w.pass(2);
  console.log('generation epoch of the key after the second window:', n0.scan.generationOf(K).epoch, '(reshare landed would be', EPOCH + 2, ')');
  assert.ok(!list.present.includes(W), 'a dealer that dealt nothing last run is left off the list where the others cover the threshold');
  assert.equal(n0.scan.generationOf(K).epoch, EPOCH + 2, 'one withholding old holder does not block every reshare');
});
