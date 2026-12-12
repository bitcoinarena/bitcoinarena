// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1189 TWO LIQUIDATION ESCROWS OF ONE FEDERATION NEVER CARRY ONE CLAIM. Before: "one escrow of a federation at a time" was each seat's own walk (firstOfFederation): an older escrow
// counted as due only once this seat held its carriers' peg-ins, and a spend counted as carrying a claim only once it was on the chain. So a younger escrow's spend for a claim went out
// while the older one's carriers were not heard yet, and when they were, the older one signed a spend for the same claim before the first was mined: both were, the claim paid twice.
// Now a holder writes the claims a spend carries as that start's (CLAIM_LOCK held) before it signs, builds no other start's spend with them, and signs none: any two signing sets of
// the census key meet, so no two escrows get a threshold for one claim.
// The world is liquidation-escrow.test.js's (real keys, real BIP-341 sighashes, a real FROST census key, one small chain) with two thefts of one federation in it.
// wf20-d1-reorg-halt-1 (audit #1489 run #4535, angle: reorgs). A CENSUS-KEY LIQUIDATION ESCROW SPEND TAKEN BACK BY A REORG STAYS IN EVERY SEAT'S liq_escrow_chain.
// walk() records a spend of the escrow once ONE confirmation shows it (INSERT OR IGNORE, never looked at again) and every later walk starts from that row. Two fully
// signed spends of one escrow exist in the normal course (a holder signs any proposal whose load height lies between the escrow's confirmation and its tip, and a
// later filer builds at a later height with a later claim). A reorg of one block that mines the other spend leaves each seat on the orphaned one: the walk asks
// for the orphaned spend's change output forever ("not confirmed here and no spend of it is known"), the spend the chain holds is never read, its carriers never
// claim their peg-ins nor pay a claim, and the orphaned spend's claims read CARRIED (terminal) although nothing carries them.
// SAFE: after the reorg the seats' walk follows the spend the chain now holds (kanban #4646): the reorged-out spend is dropped and B's claims read CARRIED by B.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { decodeLiquidationClaims } from '../../arena-protocol/src/liquidation-escrow.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { createSlashRelease } from '../src/slash-release-run.js';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const tag = (n) => taggedHash('ARENA/test/LiquidationRun', Uint8Array.of(n));
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const THRESHOLD = 4;
const dealt = (() => {
  let a0 = toScalar(tag(1));
  if (secp256k1.getPublicKey(tag(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, toScalar(tag(2)), toScalar(tag(3)), toScalar(tag(4))];
  return { publicKey: schnorr.getPublicKey(tag(1)), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
})();
const census = { key: dealt.publicKey, hex: toHex(dealt.publicKey) };
const person = (n) => { const secret = tag(100 + n); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const b32 = (n) => new Uint8Array(32).fill(n);
const display = (internal) => toHex([...internal].reverse());
const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400, SLASH_HEIGHT = 399;
const holders = [[person(50), [1, 2]], [person(51), [3]], [person(52), [4]], [person(53), [5]]];
const feeCoin = { txid: b32(0x92), vout: 0, value: 700n, script: fromHex(`5120${'93'.repeat(32)}`) };
const fedL = '1e'.repeat(32), fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const fed = (id, reserve) => ({ federation: id, status: 'OPEN', reserveKey: toHex(reserveKey(id)), reserveSats: String(reserve), exposureCapSats: '1000000' });
const RECORDS = [fed(fedL, 0), fed(fedA, 600000), fed(fedB, 100000)];
const scriptOfAddress = (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`);
const claim = (n, msat, height = 420) => ({ nonce: toHex(b32(0xc0 + n)), amountMsat: String(msat), payoutPk: `02${toHex(b32(0xd0 + n))}`, height });

// TWO THEFTS OF FEDERATION L: two accused guardians, two bonds, two proofs, two holds
const thefts = [0, 1].map((i) => {
  const accused = person(40 + i), bond = { txid: b32(0x91 + 4 * i), vout: 1 }, proof = Uint8Array.of(0x46, 7 + i, 7 + i);
  const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY };
  const hold = holdOutputKey({ ownerKey: accused.key, censusKey: census.key, panelA: [], panelB: [], bondMaturity: MATURITY, ...clocks }, { tweakPoint });
  const proofId = taggedHash('ARENA/v1/SlashProof', proof);
  const tx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(proofId, SLASH_HEIGHT, new TextEncoder().encode('arena'))] };
  const raw = serializeSpend({ ...tx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
  return { accused, bond, proof, proofId, advert, hold, start: { raw, txid: parseTransaction(raw).txid, hex: display(parseTransaction(raw).txid) } };
});
const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: 700n, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });

function chain(tip) {
  const utxo = new Map(), mempool = [], raws = new Map();
  const c = {
    tip, mined: [], mempool, utxo,
    add(txidHex, vout, value, script, height) { utxo.set(`${txidHex}:${vout}`, { sats: value, script: toHex(script), height }); },
    txOut: async (txid, vout) => { const o = utxo.get(`${txid}:${vout}`); return o ? { sats: o.sats, script: o.script, confirmations: c.tip - o.height + 1 } : null; },
    rawTx: async (txid) => raws.get(txid) || null,
    send: async (hex) => {
      const tx = parseTransaction(fromHex(hex)), txid = display(tx.txid);
      if (mempool.some((m) => m.txid === txid) || utxo.has(`${txid}:1`)) throw new Error('txn-already-in-mempool');
      for (const i of tx.inputs) {
        const name = `${display(i.previousTxid)}:${i.previousVout}`, o = utxo.get(name);
        if (!o) throw new Error('bad-txns-inputs-missingorspent');
        if (mempool.some((m) => m.spends.includes(name))) throw new Error('txn-mempool-conflict');
        if (!(i.sequence & 0x80000000) && c.tip + 1 - o.height < (i.sequence & 0xffff)) throw new Error('non-BIP68-final');
      }
      mempool.push({ txid, tx, hex, spends: tx.inputs.map((i) => `${display(i.previousTxid)}:${i.previousVout}`) });
      return txid;
    },
    mine() {
      c.tip += 1;
      for (const m of mempool.splice(0)) {
        for (const s of m.spends) utxo.delete(s);
        m.tx.outputs.forEach((o, i) => { if (o.script[0] !== 0x6a) utxo.set(`${m.txid}:${i}`, { sats: o.value, script: toHex(o.script), height: c.tip }); });
        raws.set(m.txid, fromHex(m.hex));
        c.mined.push(m);
      }
    },
  };
  return c;
}

function world({ ledger, tip = START_HEIGHT + 1 }) {
  const c = chain(tip);
  for (const t of thefts) c.add(t.start.hex, 0, BOND, t.hold.script, START_HEIGHT);
  const urlOf = (k) => `http://seat-${k}`;
  const seats = new Map(), logs = [];
  const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url), s = seats.get(u.host.slice(5));
    if (!s) return answer({ why: 'no such seat' }, 404);
    if (u.pathname === '/census-sign/commit') return answer(await s.signer.takeCommit(JSON.parse(init.body)));
    if (u.pathname === '/census-sign/share') return answer(await s.signer.takeShare(JSON.parse(init.body)));
    if (u.pathname === '/slash-release') return answer(s.run.served(u.searchParams.get('start')));
    const carriers = /^\/slash\/([0-9a-f]{64})\/carriers$/.exec(u.pathname);
    if (carriers && init.method === 'POST') { const t = await s.run.takeCarrierPegIn(carriers[1], JSON.parse(init.body)); return answer(t, t.ok ? 200 : t.status); }
    if (carriers) return answer(s.run.servedCarriers(carriers[1]));
    return answer({}, 404);
  };
  const live = { entries: [...thefts.map((t) => ({ pubkey: t.accused.key, txid: t.bond.txid, vout: t.bond.vout, bondSats: String(BOND), script: fromHex(`5120${'94'.repeat(32)}`), hold: { txid: toHex(t.start.txid), vout: 0, height: START_HEIGHT }, advert: t.advert })),
    ...holders.map(([p], i) => ({ pubkey: p.key, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert: thefts[0].advert }))] };
  const rawTx = async (txid) => { const t = thefts.find((x) => x.start.hex === txid); return t ? t.start.raw : txid === display(feeCoin.txid) ? feeFunding : c.rawTx(txid); };
  const holderList = holders.map(([p, xs]) => ({ key: p.hex, shares: xs.length }));
  const theftOf = (bytes) => thefts.find((t) => toHex(t.proof) === toHex(bytes));
  const judge = Object.assign(async () => ({ verdict: true, why: 'a theft' }), { read: (bytes) => ({ ok: true, kind: 'theft', roundId: null, contract: null, federationId: fromHex(fedL), nodePubkey: theftOf(bytes).accused.key }) });
  for (const [p, xs] of holders) {
    const shares = { shares: new Map(xs.map((x) => [x, dealt.share(x)])) };
    let made = 0;
    const port = { peginAddress: async () => `addr-${p.hex}-${made++}`, peginClaim: async () => ({ claimedMsat: 0n }), ecashBalance: async () => 0n, payouts: async () => { throw new Error('not here'); } };
    const s = { db: new DatabaseSync(':memory:') };
    s.run = createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: s.db, tweakPoint,
      tipHeight: async () => c.tip, entriesAtTip: async () => live.entries, rawTx, unspent: async (t, v) => !!(await c.txOut(t, v)), txOut: c.txOut,
      fetchProof: async (id) => (thefts.find((t) => toHex(t.proofId) === toHex(id)) || { proof: null }).proof, judge, panelsOf: () => ({ ok: false }), seatsOf: async () => [], lossesFor: async () => ({ ok: false, why: 'no round' }),
      federations: async () => RECORDS, federationsAt: async () => RECORDS, portFor: async () => port, scriptOf: scriptOfAddress, reserveKeyOf: async (fid) => reserveKey(fid), urlOf,
      heldKey: (k) => (toHex(k) === census.hex ? shares : null), thresholdOf: (k) => (k === census.hex ? THRESHOLD : null), holdersOf: async (k) => (k === census.hex ? holderList : []),
      signer: () => s.signer, send: c.send, stepMs: 0, fetchFn, log: (l) => logs.push(l), claimsOf: async (fid) => (fid === fedL ? ledger() : null) });
    s.signer = createCensusSigner({ key: p.key, work: censusKeyWork, held: (k) => (toHex(k) === census.hex ? shares : null), rosterOf: () => ({ total: 5, threshold: THRESHOLD }), check: (request) => s.run.checkOther(request) });
    seats.set(p.hex, s);
  }
  const passAll = async () => { const out = []; for (const [p] of holders) out.push(...(await seats.get(p.hex).run.pass()).map((x) => ({ by: p.hex, ...x }))); return out; };
  return { c, seats, logs, live, passAll };
}

test('wf20-d1-reorg-halt-1: a liquidation escrow spend reorged out for another signed spend of the same escrow is followed, not kept for good', async () => {
  let ledger = { accepted: [claim(1, 300_000_000)], coveredMsat: new Map(), afterWindow: false };
  const w = world({ ledger: () => ledger });
  // 1. BOTH FALLBACKS to their census-key escrows of federation L, mined; the carriers publish their peg-ins
  w.c.tip = START_HEIGHT + clocks.fallbackBlocks - 1;
  await w.passAll(); await w.passAll();
  assert.equal(w.c.mempool.length, 2, `both fallbacks went out: ${[...new Set(w.logs)].slice(-4).join(' | ')}`);
  w.c.mine();
  w.live.entries = w.live.entries.filter((e) => !e.hold);
  await w.passAll();
  w.c.tip += clocks.fallbackBlocks;
  // 2. SPEND A: the first escrow's census-key spend, carrying claim 1
  await w.passAll();
  assert.equal(w.c.mempool.length, 1, `one escrow spend went out: ${[...new Set(w.logs)].slice(-4).join(' | ')}`);
  const A = w.c.mempool.splice(0)[0];
  const E = A.spends[0];
  // 3. SPEND B of the same escrow output: a later filer at a later height, with a later claim (the holders sign it: same start, load height in range)
  ledger = { ...ledger, accepted: [...ledger.accepted, claim(2, 90_000_000, w.c.tip)] };
  w.c.tip += 1;
  await w.passAll();
  const B = w.c.mempool.find((m) => m.spends.includes(E));
  assert.ok(B && B.txid !== A.txid, `a second signed spend of ${E.slice(0, 16)} exists: ${[...new Set(w.logs)].slice(-4).join(' | ')}`);
  w.c.mempool.splice(0);
  // 4. A IS MINED (one confirmation) and every seat's walk reads it
  const eOut = w.c.utxo.get(E);
  w.c.mempool.push(A); w.c.mine();
  const seats = [...w.seats.values()];
  const startOf = (s) => thefts.map((t) => t.start.hex).find((h) => (s.run.served(h)?.liquidation?.proposals || []).some((p) => p.txid === A.txid));
  const start = startOf(seats[0]);
  for (const s of seats) { const ctx = await s.run.liquidation.contextOf(start); await s.run.liquidation.walk(ctx); }
  assert.ok(seats.every((s) => s.run.served(start).liquidation.spends.some((x) => x.txid === A.txid)), 'every seat read spend A');
  // 5. A ONE-BLOCK REORG: A's block is taken back and a block holding B takes its place (two blocks on top)
  for (const k of [...w.c.utxo.keys()]) if (k.startsWith(`${A.txid}:`)) w.c.utxo.delete(k);
  w.c.mined.splice(w.c.mined.indexOf(A), 1);
  w.c.utxo.set(E, eOut);
  w.c.tip -= 1;
  w.c.mempool.push(B); w.c.mine(); w.c.mine();
  assert.equal(w.c.utxo.has(`${A.txid}:1`), false); assert.equal(w.c.utxo.has(`${B.txid}:1`), true);
  // 6. what each seat now reads of that escrow
  const after = [];
  for (const s of seats) {
    const ctx = await s.run.liquidation.contextOf(start), at = await s.run.liquidation.walk(ctx);
    after.push({ spends: s.run.served(start).liquidation.spends.map((x) => x.txid), wait: at.wait || null, claim2: s.run.liquidation.claimState(fedL, claim(2, 0).nonce).state, claim1: s.run.liquidation.claimState(fedL, claim(1, 0).nonce).state });
  }
  console.log(`  FACTS wf20-d1-1: A ${A.txid.slice(0, 12)} (orphaned), B ${B.txid.slice(0, 12)} (on the chain). Seats read spends: ${after.map((x) => `[${x.spends.map((t) => t.slice(0, 12)).join(',')}] claim1=${x.claim1} claim2=${x.claim2} wait=${String(x.wait).slice(0, 70)}`).join(' | ')}`);
  for (const x of after) {
    assert.ok(!x.spends.includes(A.txid), 'a seat no longer reads the reorged-out spend A as the escrow\'s spend');
    assert.ok(x.spends.includes(B.txid), 'a seat reads spend B, the one the chain holds');
    assert.equal(x.wait, null, 'a seat no longer waits on the orphaned spend\'s change');
    assert.equal(x.claim2, 'carried', 'claim 2, which spend B carries, reads carried');
  }
});
