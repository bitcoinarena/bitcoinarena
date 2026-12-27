// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4580: wf20 d0-seat-halt #1 (audit #1489 run #4535, angle: ONE MALICIOUS SEAT OPERATOR). Fixture copied from liquidation-escrow.test.js.
// A census-key holder with the most shares is the first carrier of a liquidation escrow. It runs modified code: the CarrierPegIn it signs names a
// script that is no standard output (bitcoind refuses the spend with 'scriptpubkey'). Every honest holder keeps it (takeCarrierPegIn checks only the
// signature) and builds the same spend with that output first, so the census-key spend is never taken and no liquidation claim is ever paid.
// SAFE: a carrier's peg-in is a standard output (or a refused spend leaves that carrier out) - the claims are paid through an honest carrier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { decodeSlashPayoutTable, encodeSlashPayoutTable } from '../../arena-protocol/src/slash.js';
import { slashEscrowOutput } from '../../arena-protocol/src/slash-release.js';
import { claimsOwed, decodeLiquidationClaims, decodeLiquidationEscrowOutputs, encodeLiquidationEscrowOutputs, isRoundless, liquidationClaimsId, liquidationEscrowOutputsId,
  liquidationEscrowSpend, liquidationSlices, liquidationTxOf } from '../../arena-protocol/src/liquidation-escrow.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import * as genesis from '../../arena-protocol/src/genesis.js';
const { CARRIER_PAYOUT_MARGIN_MSAT } = genesis;
const CARRIER_PAYOUT_FEE_MSAT = genesis.CARRIER_PAYOUT_FEE_MSAT ?? CARRIER_PAYOUT_MARGIN_MSAT;   // before #1093 the whole margin was the payout's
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
const MARGIN = CARRIER_PAYOUT_MARGIN_MSAT.regtest;
const FEE_HOLD = CARRIER_PAYOUT_FEE_MSAT.regtest;          // what a carrier keeps back for its payout's fee (kanban #1093)
const PEGIN_FEE_MSAT = 416_000n;                         // the safe federation's walletv2 peg-in fee in the real-Fedimint liquidation run (kanban #1093)
const PAYOUT_FEE_MSAT = 352n;
const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400, SLASH_HEIGHT = 399;
const accused = person(40);
const holders = [[person(50), [1, 2]], [person(51), [3]], [person(52), [4]], [person(53), [5]]];
const proofBytes = Uint8Array.of(0x46, 7, 7);
const proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
const bond = { txid: b32(0x91), vout: 1 };
const feeCoin = { txid: b32(0x92), vout: 0, value: 700n, script: fromHex(`5120${'93'.repeat(32)}`) };
const fedL = '1e'.repeat(32), fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const fed = (id, reserve) => ({ federation: id, status: 'OPEN', reserveKey: toHex(reserveKey(id)), reserveSats: String(reserve), exposureCapSats: '1000000' });
const RECORDS = [fed(fedL, 0), fed(fedA, 600000), fed(fedB, 100000)];         // B is the safest: lowest load; L is the liquidating one
const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY };
const scriptOfAddress = (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`);
const hold = holdOutputKey({ ownerKey: accused.key, censusKey: census.key, panelA: [], panelB: [], bondMaturity: MATURITY, ...clocks }, { tweakPoint });
const escrowBare = slashEscrowOutput({ censusKey: census.key, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
const claim = (n, msat, height = 420) => ({ nonce: toHex(b32(0xc0 + n)), amountMsat: String(msat), payoutPk: `02${toHex(schnorr.getPublicKey(b32(0xd0 + n)))}`, height });

function startOf() {
  const tx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(proofId, SLASH_HEIGHT, new TextEncoder().encode('arena'))] };
  const raw = serializeSpend({ ...tx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
  return { raw, txid: parseTransaction(raw).txid, hex: display(parseTransaction(raw).txid) };
}
const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: 700n, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });

function chain(tip) {
  const utxo = new Map(), mempool = [], raws = new Map();
  const c = {
    tip, mined: [], mempool, claims: new Map(), deposits: new Map(),
    add(txidHex, vout, value, script, height) { utxo.set(`${txidHex}:${vout}`, { sats: value, script: toHex(script), height }); },
    txOut: async (txid, vout) => { const o = utxo.get(`${txid}:${vout}`); return o ? { sats: o.sats, script: o.script, confirmations: c.tip - o.height + 1 } : null; },
    rawTx: async (txid) => raws.get(txid) || null,
    send: async (hex) => {
      const tx = parseTransaction(fromHex(hex)), txid = display(tx.txid);
      // bitcoind's standardness policy (IsStandardTx): every output a known template
      const std = (b) => (b[0] === 0x6a) || (b.length === 34 && (b[0] === 0x51 || b[0] === 0x00) && b[1] === 0x20) || (b.length === 22 && b[0] === 0x00 && b[1] === 0x14);
      if (!tx.outputs.every((o) => std(o.script))) throw new Error('scriptpubkey (code 64)');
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

/** The holders' seats, each with its own store and run, on one chain; `ledger()` the one claims ledger of federation L as the claims door answers it. */
/** `walletv2`: each carrier's client has ONE peg-in address per federation, as walletv2's does (kanban #1093): deposits are kept per outpoint, and a claim asked without one reads "the balance grew". */
function world({ ledger, tip = START_HEIGHT + 1, walletv2 = false, recordsAt = () => RECORDS, scriptOfFor = () => scriptOfAddress }) {
  const start = startOf();
  const c = chain(tip);
  c.add(start.hex, 0, BOND, hold.script, START_HEIGHT);
  const urlOf = (k) => `http://seat-${k}`;
  const seats = new Map(), paid = [], logs = [];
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
  const live = { entries: [{ pubkey: accused.key, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'94'.repeat(32)}`), hold: { txid: toHex(start.txid), vout: 0, height: START_HEIGHT }, advert },
    ...holders.map(([p], i) => ({ pubkey: p.key, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert }))] };
  const rawTx = async (txid) => (txid === start.hex ? start.raw : txid === display(feeCoin.txid) ? feeFunding : c.rawTx(txid));
  const holderList = holders.map(([p, xs]) => ({ key: p.hex, shares: xs.length }));
  const judge = Object.assign(async () => ({ verdict: true, why: 'a theft' }), { read: () => ({ ok: true, kind: 'theft', roundId: null, contract: null, federationId: fromHex(fedL), nodePubkey: accused.key }) });
  for (const [p, xs] of holders) {
    const shares = { shares: new Map(xs.map((x) => [x, dealt.share(x)])) };
    let made = 0;
    const clients = new Map();
    const portOf = (fid) => {
      if (!clients.has(fid)) {
        let held = 0n;
        const claimOf = (address, opts) => {
          if (opts && opts.outpoint && c.deposits.has(opts.outpoint)) { const d = c.deposits.get(opts.outpoint); d.counted = true; return d.msat; }
          const on = [...c.deposits.values()].filter((d) => d.address === address);
          if (!on.length) return c.claims.get(address) ?? 0n;
          // THE BALANCE GREW: every deposit on that address not counted yet, whoever's it is
          const m = on.filter((d) => !d.counted).reduce((a, d) => a + d.msat, 0n);
          for (const d of on) d.counted = true;
          if (m <= 0n) throw new Error('the peg-in is not claimed yet');
          return m;
        };
        clients.set(fid, { peginAddress: async () => (walletv2 ? `addr-${p.hex}-${fid}` : `addr-${p.hex}-${fid}-${made++}`), peginClaim: async (address, opts) => { const m = claimOf(address, opts); held += m; return { claimedMsat: m }; },
          ecashBalance: async () => held,
          payouts: async (list) => {
            const out = list.reduce((a, x) => a + x.msat, 0n);
            if (out + PAYOUT_FEE_MSAT > held) throw new Error(`the client holds ${held} msat, not ${out} and the fee`);
            held -= out + PAYOUT_FEE_MSAT;
            paid.push({ carrier: p.hex, federation: fid, list });
            return { txid: 'cc'.repeat(32), payouts: list.map((x, i) => ({ refundPk: x.key, outIdx: i })) };
          } });
      }
      return clients.get(fid);
    };
    const s = {};
    s.run = createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: new DatabaseSync(':memory:'), tweakPoint,
      tipHeight: async () => c.tip, entriesAtTip: async () => live.entries, rawTx, unspent: async (t, v) => !!(await c.txOut(t, v)), txOut: c.txOut,
      fetchProof: async () => proofBytes, judge, panelsOf: () => ({ ok: false }), seatsOf: async () => [], lossesFor: async () => ({ ok: false, why: 'no round' }),
      federations: async () => RECORDS, federationsAt: async (h) => recordsAt(h), portFor: async (fid) => portOf(fid), scriptOf: scriptOfFor(p), reserveKeyOf: async (fid) => reserveKey(fid), urlOf,
      heldKey: (k) => (toHex(k) === census.hex ? shares : null), thresholdOf: (k) => (k === census.hex ? THRESHOLD : null), holdersOf: async (k) => (k === census.hex ? holderList : []),
      signer: () => s.signer, send: c.send, stepMs: 0, fetchFn, log: (l) => logs.push(l), claimsOf: async (fid) => (fid === fedL ? ledger() : null) });
    s.signer = createCensusSigner({ key: p.key, work: censusKeyWork, held: (k) => (toHex(k) === census.hex ? shares : null), rosterOf: () => ({ total: 5, threshold: THRESHOLD }), check: (request) => s.run.checkOther(request) });
    seats.set(p.hex, s);
  }
  const passAll = async () => { const out = []; for (const [p] of holders) out.push(...(await seats.get(p.hex).run.pass()).map((x) => ({ by: p.hex, ...x }))); return out; };
  const carryAll = async () => { const out = []; for (const [p] of holders) out.push(...(await seats.get(p.hex).run.carry())); return out; };
  return { c, seats, paid, logs, start, live, passAll, carryAll, run: (p) => seats.get(p.hex).run };
}
/** Each output of mined `m` to a carrier's one walletv2 address lands there as its own deposit, credited its value less the federation's peg-in fee (kanban #1093). */
const depositAll = (w, m, feeMsat) => {
  for (const [p] of holders) for (const fid of [fedA, fedB]) {
    const address = `addr-${p.hex}-${fid}`;
    m.tx.outputs.forEach((o, i) => { if (toHex(o.script) === toHex(scriptOfAddress(address))) w.c.deposits.set(`${m.txid}:${i}`, { address, msat: o.value * 1000n - feeMsat, counted: false }); });
  }
};
/** Each output of `tx` to a carrier's peg-in address claims exactly its value (its client's claim). */
const claimAll = (w, tx) => {
  for (const [p] of holders) for (const fid of [fedA, fedB]) for (let n = 0; n < 8; n++) {
    const address = `addr-${p.hex}-${fid}-${n}`, i = tx.outputs.findIndex((o) => toHex(o.script) === toHex(scriptOfAddress(address)));
    if (i >= 0) w.c.claims.set(address, tx.outputs[i].value * 1000n);
  }
};


const BAD = Uint8Array.from([0x76, 0xa9, 0x88, 0xac, ...new Uint8Array(40).fill(0xee)]);   // signed by its node, a template bitcoind does not relay

test('one carrier holder\'s non-standard CarrierPegIn script does not stop the liquidation escrow from paying the claims', async () => {
  const ledger = { accepted: [claim(1, 300_000_000), claim(2, 120_000_000, 421)], coveredMsat: new Map(), afterWindow: false };
  const evil = holders[0][0];
  const w = world({ ledger: () => ledger, scriptOfFor: (p) => (p.hex === evil.hex ? () => BAD : scriptOfAddress) });
  w.c.tip = START_HEIGHT + clocks.fallbackBlocks - 1;
  await w.passAll();
  assert.equal(w.c.mempool.length, 1, 'the fallback went out');
  w.c.mine(); w.live.entries = w.live.entries.filter((e) => !e.hold);
  await w.passAll();
  // the honest holders keep the malicious carrier's peg-in as they keep any signed one
  const kept = w.run(holders[1][0]).liquidation;
  w.c.tip += clocks.fallbackBlocks;
  const said = [];
  for (let i = 0; i < 6 && !w.c.mempool.length; i++) { said.push(...(await w.passAll()).map((x) => x.why).filter(Boolean)); w.c.tip += 1; }
  assert.equal(w.c.mempool.length, 1, `the census-key escrow spend never goes out: ${[...new Set(said)].slice(0, 3).join(' | ')} || ${[...new Set(w.logs)].filter((l) => /liquidation/.test(l)).slice(0, 2).join(' | ')}`);
  assert.ok(!w.c.mempool[0].tx.outputs.some((o) => toHex(o.script) === toHex(BAD)), 'no output to the non-standard script');
  assert.ok(kept);
});

test('control: with every carrier honest the same world, under the same standardness rule, pays the claims', async () => {
  const ledger = { accepted: [claim(1, 300_000_000), claim(2, 120_000_000, 421)], coveredMsat: new Map(), afterWindow: false };
  const w = world({ ledger: () => ledger });
  w.c.tip = START_HEIGHT + clocks.fallbackBlocks - 1;
  await w.passAll(); w.c.mine(); w.live.entries = w.live.entries.filter((e) => !e.hold);
  await w.passAll();
  w.c.tip += clocks.fallbackBlocks;
  await w.passAll();
  assert.equal(w.c.mempool.length, 1);
});
