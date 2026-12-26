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


// KANBAN #4728 (audit wf20 c0-seat-census #3): ONE HOLDER SIGNS AS MANY RECORDS AS IT LIKES. POST /census-dkg/statement kept every (node, recordId) a holder signed, with
// no cap per node: one bonded holder posts 2000 records, each honest seat stores them all, lists them on GET /census-dkg, and every peer's gather() pulls them too.
// Two records already name an equivocator: at most two per node are kept, the first two, and a third is refused at the door.
test('kanban #4728: one holder cannot grow every honest seat\'s statement rows without bound', async () => {
  const w = network(Array.from({ length: 4 }, () => BOND));
  await w.pass(2);
  const [honest, , , evil] = w.nodes;
  const run = honest.run.status().run.runId;
  const N = 2000, said = [];
  for (let i = 0; i < N; i++) {
    const recordId = new Uint8Array(32); recordId[0] = 0xee; recordId[28] = i >>> 24; recordId[29] = (i >>> 16) & 255; recordId[30] = (i >>> 8) & 255; recordId[31] = i & 255;
    said.push(honest.run.takeStatement({ run, node: toHex(evil.key), recordId: toHex(recordId), signature: toHex(schnorr.sign(recordId, evil.secret)) }));
  }
  assert.ok(said[0].ok && said[1].ok, 'the first two records are taken');
  assert.equal(said[2].ok, false, 'a third is refused');
  // the same record again is still fine
  const again = new Uint8Array(32); again[0] = 0xee; again[31] = 1;
  assert.ok(honest.run.takeStatement({ run, node: toHex(evil.key), recordId: toHex(again), signature: toHex(schnorr.sign(again, evil.secret)) }).ok);
  await w.pass(1);
  const rows = w.nodes.slice(0, 3).map((n) => n.store.statements(fromHex(run)).filter((s) => toHex(s.node) === toHex(evil.key)).length);
  const listed = JSON.stringify(honest.run.heldOf(run)).length;
  console.log('statement rows by the one holder at honest seats 0..2:', rows.join(' '), '| GET /census-dkg answer bytes at seat 0:', listed);
  assert.ok(rows.every((n) => n <= 2), 'at most two records per node are kept: two already name it an equivocator');
  assert.ok(listed < 10000, 'the GET /census-dkg answer stays small');
});
