// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HOLDER'S LATE COMPLAINT AGAINST ITS OWN DEAL (kanban #4814, audit wf20 e0-seat-census #1): kept back past the check and handed to the seats that have not signed yet, it
// split the honest holders over two records and the census key failed every epoch. Real keygen; the chain and the wire between nodes are in memory.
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
import { lagrangeOf, makeCensusComplaint, encodeCensusComplaint, censusComplaintHolds } from '../../arena-protocol/src/census-dkg.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { feldmanGroup } from '../src/curve.js';
import { CensusDkg } from '../src/dkg.js';
import { randomBytes } from 'node:crypto';
import { scalarFrom32, FIELD } from '../../arena-protocol/src/shares.js';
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

function runOf(w) {
  const { holders, total, threshold } = censusKeyShares({ entries: w.list, network: NETWORK });
  const censusHeight = censusHeightOfEpoch(EPOCH, NETWORK, CONF);
  return { runId: censusRunId({ networkId: NET, epoch: EPOCH, censusHeight, holders, threshold }), networkId: NET, epoch: EPOCH, censusHeight, holders, total, threshold, needed: threshold };
}

/** The dealer's complaint about its own deal, as code before ruling 21954 on #6273 built it: it proves itself. */
async function complaintOf(evil, run, x, bytes) {
  const deal = decodeCensusDeal(bytes);
  const made = makeCensusComplaint({ deal, x, secret: evil.secret, nonce: (scalarFrom32(new Uint8Array(randomBytes(32))) % (FIELD - 1n)) + 1n, curve: feldmanGroup });
  const proven = await censusComplaintHolds({ complaint: made, deal, holders: run.holders, curve: feldmanGroup });
  assert.equal(proven.ok, true, proven.why);
  return encodeCensusComplaint(made);
}

// WF20 e0-seat-census #1: ONE BONDED HOLDER DEALS ITSELF A CROOKED SHARE AND HOLDS ITS OWN COMPLAINT BACK. The share sealed to its own x does not open, which no
// honest holder can see (each opens only its own). At the midpoint it says nothing; once the first honest holders have signed their statement (from
// midpoint + 1, signed once per run) it hands its proven complaint to the rest. Those drop its deal, the first ones keep it: two records, none reaches the
// threshold, the census key fails every epoch on one seat's timing. The safe behaviour: a complaint the holder kept back past the check does not split
// the honest holders - they still agree on one record (or one that signed re-signs), and the key forms.
test('wf20-e0-1: one holder\'s late complaint against its own crooked deal does not stop the census key', async () => {
  const w = network(Array.from({ length: 6 }, () => BOND));
  const evil = w.nodes[5];
  { const own = evil.run.pass; evil.run.pass = async () => { try { return await own(); } catch { return {}; } }; }   // its own crooked share fails its own finish: that is its loss alone
  await w.pass(2);
  const id = fromHex(w.nodes[0].run.status().run.runId);
  assert.deepEqual(w.nodes.map((n) => n.store.dealers(id).length), [6, 6, 6, 6, 6, 6], 'all six deals everywhere');
  // its one deal, signed by its node key, with the share sealed to its OWN x made garbage; the same bytes at every node (no equivocation)
  const run = { ...runOf(w), runId: id };
  const mine = run.holders.find((h) => h.key === toHex(evil.key));
  const d = decodeCensusDeal(splitSignedCensusDeal(evil.store.dealOf(id, evil.key)).bytes);
  d.sealed = d.sealed.map((s) => (s.x === mine.ids[0] ? { x: s.x, bytes: new Uint8Array(randomBytes(s.bytes.length)) } : s));
  const bytes = encodeCensusDeal(d);
  const wire = joinSignedCensusDeal(bytes, schnorr.sign(censusDealId(decodeCensusDeal(bytes)), evil.secret));
  for (const n of w.nodes) n.db.prepare('UPDATE census_key_deals SET wire = ? WHERE dealer = ?').run(Buffer.from(wire), Buffer.from(evil.key));
  // ruling 21954 on #6273: a check makes no complaint, it only names the dealer it drops; the complaint here is built as older code built it
  const seen = await censusKeyWork({ kind: 'check', key: evil.key, secret: evil.secret, run, deals: [bytes] });
  assert.deepEqual(seen.bad, [toHex(evil.key)], 'the evil seat cannot open its own share');
  assert.equal('complaints' in seen, false, 'and a check answers no complaint');
  const complaint = await complaintOf(evil, run, mine.ids[0], bytes);
  // ruling 21954 on #6273: a complaint in a peer's list is not read
  let listed = 0;
  { const own = evil.run.heldOf; evil.run.heldOf = (x) => { const h = own(x); if (!h) return h; listed++; return { ...h, complaints: [toHex(complaint)] }; }; }
  await w.to(midpoint);                 // the check at the midpoint: no honest holder can see the crooked share
  assert.ok(w.nodes.slice(0, 5).every((n) => n.store.complaints(id).length === 0), 'no complaint kept at the midpoint');
  w.c.mine();                           // midpoint + 1: statements may be signed
  for (const n of w.nodes.slice(0, 3)) { await n.scan.pass(); await n.run.pass(); }   // the first three honest seats sign, as their passes come
  for (const n of w.nodes.slice(3, 5)) { const t = await n.run.takeComplaint(complaint); assert.equal(t.ok, false, `node ${n.index} refuses the late complaint`); }
  await w.pass(4);
  for (let i = 0; i < 4; i++) { w.c.mine(); await w.pass(2); }
  const honest = w.nodes.slice(0, 5).map((n) => n.run.status().run.state);
  console.log('records signed by honest holders:', honest.map((s) => (s.recordId || '').slice(0, 12)).join(' '), 'complete:', honest.map((s) => s.complete ?? null).join(' '));
  assert.ok(honest.every((s) => Number.isInteger(s.complete)), 'the five honest holders (threshold 5 of 6) make the key despite one holder\'s late complaint');
  // ruling 21954 on #6273: no node keeps a complaint, no honest one drops the dealer, and the seat that could not open the deal keeps no share
  assert.ok(listed > 0, 'a peer asked for the list that carries the complaint');
  assert.ok(w.nodes.every((n) => n.store.complaints(id).length === 0), 'no complaint kept anywhere');
  assert.ok(honest.every((s) => !(s.bad || []).includes(toHex(evil.key))), 'no honest holder dropped the dealer');
  assert.equal(evil.run.status().run.state.complete ?? null, null, 'the seat that could not open a deal of the agreed set keeps no share');
});

// ruling 21954 on #6273: no complaint is taken at any height
test('kanban #4814: a holder\'s complaint against its own deal is refused even before the statements, and the key forms', async () => {
  const w = network(Array.from({ length: 6 }, () => BOND));
  const evil = w.nodes[5];
  { const own = evil.run.pass; evil.run.pass = async () => { try { return await own(); } catch { return {}; } }; }   // its own crooked share fails its own finish: that is its loss alone
  await w.pass(2);
  const id = fromHex(w.nodes[0].run.status().run.runId);
  const run = { ...runOf(w), runId: id };
  const mine = run.holders.find((h) => h.key === toHex(evil.key));
  const d = decodeCensusDeal(splitSignedCensusDeal(evil.store.dealOf(id, evil.key)).bytes);
  d.sealed = d.sealed.map((s) => (s.x === mine.ids[0] ? { x: s.x, bytes: new Uint8Array(randomBytes(s.bytes.length)) } : s));
  const bytes = encodeCensusDeal(d);
  const wire = joinSignedCensusDeal(bytes, schnorr.sign(censusDealId(decodeCensusDeal(bytes)), evil.secret));
  for (const n of w.nodes) n.db.prepare('UPDATE census_key_deals SET wire = ? WHERE dealer = ?').run(Buffer.from(wire), Buffer.from(evil.key));
  const complaint = await complaintOf(evil, run, mine.ids[0], bytes);
  await w.to(midpoint);
  // at the midpoint, before any statement: some seats would hear it and some not as the block turns, so nobody takes it
  for (const n of w.nodes.slice(0, 5)) { const t = await n.run.takeComplaint(complaint); assert.equal(t.ok, false, `node ${n.index} refuses a dealer's complaint about its own deal`); }
  assert.ok(w.nodes.every((n) => n.store.complaints(id).length === 0), 'and none keeps it');
  for (let i = 0; i < 4; i++) { w.c.mine(); await w.pass(2); }
  const honest = w.nodes.slice(0, 5).map((n) => n.run.status().run.state);
  assert.equal(new Set(honest.map((s) => s.recordId)).size, 1, 'one record');
  assert.ok(honest.every((s) => Number.isInteger(s.complete)), 'the key forms');
});
