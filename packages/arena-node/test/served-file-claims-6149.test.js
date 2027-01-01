// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149, #6156: every honest seat holds the same claims against a slashed hoster, whatever a claimant and up to two dishonest seats send to
// whom, and the players are paid. Real seats at their own doors; the payout runs are the real release run over a chain held here.
// Model: spec/tla/slash-claims.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round, POCKET_ROUNDS_PER_SEAT } from '../src/round.js';
import { pruneUnusedRounds } from '../src/transcript-prune.js';
import { seriesTemplate, seriesRound, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { HOSTED } from './plugins/hosted.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { createSlashClaimBook } from '../src/served-file-claims.js';
import { gathersOf, handedOver } from './census-sign-gathered.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { vsizeOfSpend } from '../../arena-protocol/src/slash-release.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { encodeRoundContract, encodeEntryContract, decodeEntryContract, decodeRoundContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { ownCpu } from './own-cpu.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { slashClaimDigest, slashClaimTimeDigest, slashClaimWordDigest, slashPayoutDigest } from '../../arena-protocol/src/served-file.js';
import { pocketTicketId, pocketTicketToJson, pocketTicketFromJson, pocketTicketStands, pocketLockedDigest, pocketLockedAskDigest, pocketLockShownDigest } from '../../arena-protocol/src/pocket.js';
import { arenaLockFor, arenaLockContractId, arenaLockFieldsToJson, fallbackAfterFor, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { encodeSeatingCertificate, seatingId, signSeatingBound, signSeen } from '../../arena-protocol/src/seating.js';
import { pocketEntryDigest } from '../../arena-protocol/src/entry-proof.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
// after the spy above: the node loads the callers too, and the window fixture loads the node
const { contractFor } = await import('./window-fixture.js');
const { serve } = await import('../src/server.js');
const { createSlashRelease, ROUNDLESS_FALLBACK_VB } = await import('../src/slash-release-run.js');

const key = (n) => { const sk = taggedHash('ARENA/test/Claims6149', new TextEncoder().encode(String(n))); return { sk, hex: toHex(schnorr.getPublicKey(sk)), pub: schnorr.getPublicKey(sk) }; };
const SLASHED = key('slashed');
const DISHONEST = [key('dishonest-1'), key('dishonest-2')];
const PROOF_BYTES = Uint8Array.from([6, 1, 4, 9]);
const PROOF = toHex(taggedHash('ARENA/v1/SlashProof', PROOF_BYTES));
const PROOF2_BYTES = Uint8Array.from([7, 7, 0, 6]), PROOF2 = toHex(taggedHash('ARENA/v1/SlashProof', PROOF2_BYTES));   // the same hoster's other bond
const T0 = Date.now() - 60000;
const ESCROW_MSAT = 1_000_000_000n;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const payToOf = (n) => `5120${toHex(taggedHash('ARENA/test/PayTo', new TextEncoder().encode(String(n))))}`;

/** One player's pocket ticket at the slashed hoster, and what that player and a dishonest seat can sign over it. */
function ticketBook(base = T0) {
  const tickets = new Map();
  return {
    read: 0,
    stands(json) { this.read++; return tickets.get(json.id) || null; },
    open(name, amountMsat = 20_000_000n, issuedMs = base - 7200e3) {
      const player = key(`player-${name}`), id = toHex(taggedHash('ARENA/test/Ticket', new TextEncoder().encode(name)));
      tickets.set(id, { id, hoster: SLASHED.hex, round: 'cd'.repeat(32), player: player.hex, amountMsat, issuedMs, expiryMs: base + 3600e3 });
      /** A claim as a body: `payTo` signed by the player; `by` a seat key that stamps it `atMs`. */
      return (payTo, { by = null, atMs = 0, slash = PROOF, ...extra } = {}) => ({ slash, ticket: { id }, sigs: [], payTo,
        sig: toHex(schnorr.sign(slashClaimDigest({ slashId: slash, payTo }), player.sk)),
        ...(by ? { stamp: { seat: by.hex, atMs, sig: toHex(schnorr.sign(slashClaimTimeDigest({ slashId: slash, ticketId: id, atMs }), by.sk)) } } : {}), ...extra });
    },
  };
}

/**
 * `n` honest seats that are each other's census, with the two dishonest seats' keys in it (nothing answers at theirs). `cut(i, j)`: i cannot reach j.
 * `censusAt(i, height, all)` what seat i reads as the census at a height, `marker` the slash's. `need` how many of the seats' words decide a claim they
 * cannot judge alike; `unread` holds `${i}:${ticket id}` where seat i cannot judge that ticket.
 */
async function seats(n, { settleMs, censusAt, marker, markerOf = () => marker, slash = { confirmed: T0 }, second = null, base = T0, need = 0 } = {}) {
  const tickets = ticketBook(base), cuts = new Set(), unread = new Set(), all = [];
  for (let i = 0; i < n; i++) {
    const d = await serve(openStore(':memory:'), { port: 0, servedFileGiven: {
      claimSettleMs: settleMs,
      ...(censusAt && { censusAt: (height) => censusAt(i, height, all) }),
      peers: () => [...all.filter((_, j) => j !== i && !cuts.has(`${i}>${j}`)).map((s) => ({ node: s.hex, base: s.base })), ...DISHONEST.map((k) => ({ node: k.hex, base: 'http://127.0.0.1:1' }))],
      slashOf: (p) => (p === PROOF ? { id: PROOF, node: SLASHED.hex, offenceMs: slash.confirmed - 3600e3, slashMs: slash.confirmed, confirmedMs: slash.confirmed, escrowMsat: ESCROW_MSAT, ...(markerOf() !== undefined && { markerHeight: markerOf() }) }
        : p === PROOF2 && second ? { id: PROOF2, node: SLASHED.hex, offenceMs: second.offenceMs, slashMs: second.confirmed, confirmedMs: second.confirmed, escrowMsat: ESCROW_MSAT } : null),
      ...(need && { bearersOf: () => [{ shares: new Map(all.map((s) => [s.hex, 1])), need }], ticketRead: (json) => tickets.stands(json) }),
      ticketStands: (json) => (unread.has(`${i}:${json.id}`) ? null : tickets.stands(json)) } });
    all.push({ d, hex: toHex(d.round.pubkey), base: `http://127.0.0.1:${d.port}` });
  }
  const post = async (i, body) => {
    const r = await fetch(`${all[i].base}/slash-claim`, { method: 'POST', body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const bookOf = (i) => all[i].d.round.db.prepare('SELECT ticket_id, at_ms, body FROM served_file_claims ORDER BY at_ms, ticket_id').all()
    .map((r) => `${r.ticket_id.slice(0, 6)} ${r.at_ms - T0} ${JSON.parse(r.body).payTo.slice(4, 10)}`);
  const listOf = async (i) => (await (await fetch(`${all[i].base}/slash-payout?proof=${PROOF}`)).json()).due.map((d) => `${d.ticket.slice(0, 6)} ${d.payTo.slice(4, 10)} ${d.msat}`);
  /** Waits until no book has changed for longer than the gap between two passes of one claim. */
  const quiet = async () => {
    let was = '', since = Date.now();
    for (const end = Date.now() + 30000; Date.now() < end;) {
      const is = JSON.stringify(all.map((_, i) => bookOf(i)));
      if (is !== was) { was = is; since = Date.now(); } else if (Date.now() - since > 1600) return;
      await wait(100);
    }
    throw new Error('the books never came to rest');
  };
  const agree = async (what) => {
    await quiet();
    for (let i = 1; i < n; i++) {
      assert.deepEqual(bookOf(i), bookOf(0), `${what}: seat ${i} holds other claims than seat 0`);
      assert.deepEqual(await listOf(i), await listOf(0), `${what}: seat ${i} pays another list than seat 0`);
    }
    return bookOf(0);
  };
  const close = () => Promise.all(all.map((s) => s.d.close()));
  return { all, tickets, cuts, unread, post, bookOf, listOf, quiet, agree, close };
}

const b32 = (n) => new Uint8Array(32).fill(n);
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
// THE CENSUS KEY: a polynomial under an even key, so `threshold` of the holders' shares sign, one each
const censusOf = (threshold) => {
  const seed = key('census').sk;
  let a0 = toScalar(seed);
  if (secp256k1.getPublicKey(seed, true)[0] === 3) a0 = N - a0;
  const co = [a0, ...Array.from({ length: threshold - 1 }, (_, i) => toScalar(key(`c${i + 1}`).sk))];
  return { key: schnorr.getPublicKey(seed), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
};

/**
 * The slashed hoster's bond started on chain, and every seat of `s` a holder of the census key with the real release run over its own claims. A
 * holder asked for its share runs `check`, as on a seat. `asked[i]` what seat i answered each ask.
 */
function holders(s, { nowOf = () => Date.now, sends = (ask) => ask, threshold = 3, second = false, startFee = 700n, generationAt = () => ({ epoch: 3, height: 1 }) } = {}) {   // a live seat hands its holders a generation
  const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
  const census = censusOf(threshold), censusHex = toHex(census.key);
  const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400;
  const hold = holdOutputKey({ ownerKey: SLASHED.pub, censusKey: census.key, panelA: [], panelB: [], bondMaturity: MATURITY, ...clocks }, { tweakPoint });
  const feeCoin = { txid: b32(0x82), value: startFee, script: fromHex(`5120${'83'.repeat(32)}`) };
  /** The start of a bond of the slashed hoster under a proof, `at` its height. */
  const startOf = (bond, proof, at) => {
  const startTx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(fromHex(proof), at - 1, new TextEncoder().encode('arena'))] };
  const startRaw = serializeSpend({ ...startTx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(SLASHED.pub, census.key), new Uint8Array(65)], [new Uint8Array(64)]] });
  const startTxid = parseTransaction(startRaw).txid;
  return { raw: startRaw, hex: toHex([...startTxid].reverse()), at, entry: (advert) => ({ pubkey: SLASHED.pub, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'84'.repeat(32)}`), hold: { txid: toHex(startTxid), vout: 0, height: at }, advert }) };
  };
  const starts = [startOf({ txid: b32(0x81), vout: 1 }, PROOF, START_HEIGHT), ...(second ? [startOf({ txid: b32(0x91), vout: 0 }, PROOF2, START_HEIGHT + 2)] : [])];
  const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: startFee, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });
  const chain = { tip: START_HEIGHT + clocks.fallbackBlocks - 1, utxo: new Map(starts.map((x) => [`${x.hex}:0`, { at: x.at, script: toHex(hold.script), sats: BOND }])), sent: [],
    timeAt: (height) => Date.now() - (chain.tip - height) * 600e3 };
  const txOut = async (txid, vout) => { const u = chain.utxo.get(`${txid}:${vout}`); return u && u.at <= chain.tip && !(u.goneAt <= chain.tip) ? { confirmations: chain.tip - u.at + 1, script: u.script, sats: u.sats } : null; };
  const send = async (hex) => {
    const tx = parseTransaction(fromHex(hex)), txid = toHex([...tx.txid].reverse());
    if (chain.sent.some((x) => x.txid === txid)) throw new Error('txn-already-known');
    const spends = tx.inputs.map((i) => `${toHex([...i.previousTxid].reverse())}:${i.previousVout}`);
    if (!spends.every((o) => chain.utxo.has(o) && !chain.utxo.get(o).goneAt)) throw new Error('bad-txns-inputs-missingorspent');
    const fee = Number(spends.reduce((n, o) => n + BigInt(chain.utxo.get(o).sats), 0n) - tx.outputs.reduce((n, o) => n + o.value, 0n));
    const vsize = vsizeOfSpend({ version: tx.version, locktime: tx.locktime, inputs: tx.inputs.map((i) => ({ txid: i.previousTxid, vout: i.previousVout, sequence: i.sequence })), outputs: tx.outputs, witnesses: tx.witnesses });
    if (fee < vsize * (chain.minRate || 0)) throw new Error(`min relay fee not met, ${fee} < ${vsize * chain.minRate}`);
    const at = chain.tip + (chain.lag ? 1 : 0);   // `lag`: it waits for the next block, and until then its coins read unspent
    spends.forEach((o) => (chain.lag ? Object.assign(chain.utxo.get(o), { goneAt: at }) : chain.utxo.delete(o)));
    tx.outputs.forEach((o, i) => chain.utxo.set(`${txid}:${i}`, { at, script: toHex(o.script), sats: o.value }));
    chain.sent.push({ txid, outputs: tx.outputs.map((o) => toHex(o.script)), fee, vsize, at, spends, raw: fromHex(hex) });
    return txid;
  };
  /** What spent an output, off the blocks from..to, as chainSpenderOf reads them; and a transaction of a block. */
  const spenderOf = async (txid, vout, from, to) => { const x = chain.sent.find((y) => y.at >= from && y.at <= to && y.spends.includes(`${txid}:${vout}`)); return x ? { txid: x.txid, height: x.at } : null; };
  const rawTx = async (t) => (starts.find((x) => x.hex === t)?.raw ?? (t === toHex([...feeCoin.txid].reverse()) ? feeFunding : chain.sent.find((x) => x.txid === t)?.raw ?? null));
  const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: SLASHED.pub, bondMaturityHeight: MATURITY };
  const entries = [...starts.map((x) => x.entry(advert)),
    ...s.all.map((x, i) => ({ pubkey: x.d.round.pubkey, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert }))];
  const runs = [], signers = [], dbs = [], asked = s.all.map(() => []), down = new Set();
  const out = { sends };   // `sends` may be another one later
  const urlOf = (k) => `http://holder-${k}`;
  const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchFn = async (url, init) => {
    const u = new URL(url), i = s.all.findIndex((x) => u.host === `holder-${x.hex}`);
    if (down.has(i)) throw new Error('connect ECONNREFUSED');
    if (u.pathname === '/slash-release') return answer(runs[i].served(u.searchParams.get('start')));
    if (u.pathname === '/census-sign/commit') { const said = await signers[i].takeCommit(out.sends(JSON.parse(init.body))); asked[i].push(said.ok ? 'signs' : said.why); return answer(said); }
    if (u.pathname === '/census-sign/share') return answer(await signers[i].takeShare(JSON.parse(init.body)));
    return { ok: false, status: 404, text: async () => 'no such door' };
  };
  s.all.forEach((x, i) => {
    const shares = { shares: new Map([[i + 1, census.share(i + 1)]]) };
    const hooks = x.d.servedFileHooks;
    runs.push(createSlashRelease({ key: x.d.round.pubkey, secret: x.d.round.identity.secret, networkId: NETWORK_ID_REGTEST, clocks, db: (dbs[i] = new DatabaseSync(':memory:')), tweakPoint,
      tipHeight: async () => chain.tip, entriesAtTip: async () => entries, rawTx, spenderOf,
      unspent: async () => true, txOut, send, fetchProof: async (id) => (toHex(id) === PROOF2 ? PROOF2_BYTES : PROOF_BYTES), judge: Object.assign(async () => ({ verdict: true, held: { offence: 'SERVED_FOREIGN_FILE' } }), { read: () => ({ ok: true, kind: 'served-file' }) }),
      panelsOf: () => ({ ok: false }), seatsOf: async () => [], federations: async () => [], urlOf, fetchFn, stepMs: 0,
      heldKey: (k) => (toHex(k) === censusHex ? shares : null), thresholdOf: (k) => (k === censusHex ? threshold : null), holdersOf: async () => s.all.map((y, j) => ({ key: y.hex, shares: 1, ...(generationAt && { ids: [j + 1] }) })), generationAt,
      signer: () => signers[i], now: nowOf(i), chainTimeAt: async (height) => (chain.timeOf ? chain.timeOf(i, height) : chain.timeAt(height)), servedFilePayoutOf: hooks.payoutOf, servedFileClaims: hooks.claims, relayFloor: async () => chain.floors?.[i] ?? null, log: process.env.DBG6149 ? (...a) => console.log('DBG', i, chain.tip, ...a) : undefined }));
    signers.push(createCensusSigner({ key: x.d.round.pubkey, work: censusKeyWork, held: (k) => (toHex(k) === censusHex ? shares : null), rosterOf: () => ({ total: s.all.length, threshold }),
      check: (request) => runs[i].checkOther(request) }));
  });
  /** Seat i files the fallback: the sent one, or null. */
  const fallback = async (i) => { const before = chain.sent.length; const done = await runs[i].pass(); return chain.sent.length > before ? chain.sent.at(-1) : (asked.refused = done, null); };
  /** Seat i asks for the next payout batch, at `height`, once the escrow's leaf has opened. */
  const payout = async (i, height = chain.tip + clocks.fallbackBlocks) => { chain.tip = height; const before = chain.sent.length; await runs[i].servedFile.pass(); return chain.sent.length > before ? chain.sent.at(-1) : null; };
  const clear = () => { for (const a of asked) a.length = 0; };
  /** Every holder reads the start before its fallback opens. */
  const read = async () => { const open = chain.tip; chain.tip = START_HEIGHT; for (const r of runs) await r.pass(); chain.tip = open; };
  return Object.assign(out, { starts, runs, chain, asked, down, read, fallback, payout, clear, entries, dbs, signers });
}
const paid = (tx, ...payTos) => { assert.ok(tx, 'nothing was signed and sent'); for (const p of payTos) assert.ok(tx.outputs.includes(p), `the spend pays ${p.slice(4, 10)}`); };
/** Seat `down` misses what `during` does: nothing reaches it. */
async function missing(s, down, during) {
  for (let j = 0; j < s.all.length; j++) if (j !== down) s.cuts.add(`${j}>${down}`);
  await during();
  await s.quiet();
  s.cuts.clear();
}

describe('the claims against a slashed hoster', { concurrency: true }, () => {
  test('#6149 one claimant signs two payTos under one stamp and hands each to other seats: all keep the lower payTo', async () => {
    const s = await seats(4);
    try {
      const claim = s.tickets.open('a'), [lo, hi] = [payToOf(1), payToOf(2)].sort();
      const stamp = { by: DISHONEST[0], atMs: Date.now() };
      for (const [i, payTo] of [hi, hi, lo, lo].entries()) assert.ok((await s.post(i, claim(payTo, stamp))).ok);
      const book = await s.agree('two payTos at one time');
      assert.equal(book.length, 1); assert.ok(book[0].endsWith(lo.slice(4, 10)), book[0]);
      // the dishonest seat puts the other payTo under an HONEST seat's stamp: that seat takes it back as every other does
      const b = s.tickets.open('b');
      await s.post(0, b(hi));
      await s.agree('one claim');
      const stamp0 = JSON.parse(s.all[0].d.round.db.prepare("SELECT body FROM served_file_claims WHERE ticket_id = ?").get(b(hi).ticket.id).body).stamp;
      await s.post(1, b(lo, { stamp: stamp0 }));
      const two = await s.agree('two payTos under an honest stamp');
      assert.ok(two.every((line) => line.endsWith(lo.slice(4, 10))), String(two));
    } finally { await s.close(); }
  });

  test('#6149 a dishonest seat hands an earlier stamp to one seat only: every seat takes it, and orders alike', async () => {
    const s = await seats(4);
    try {
      const a = s.tickets.open('a'), b = s.tickets.open('b');
      const t = Date.now() - 20000;
      for (let i = 0; i < 4; i++) { await s.post(i, a(payToOf(1), { by: DISHONEST[0], atMs: t })); await s.post(i, b(payToOf(2), { by: DISHONEST[0], atMs: t + 10 })); }
      await s.agree('two honest claims');
      await s.post(2, b(payToOf(2), { by: DISHONEST[1], atMs: t - 10 }));
      const book = await s.agree('an earlier stamp at one seat');
      assert.ok(book[0].endsWith(payToOf(2).slice(4, 10)), `the earlier stamp goes first: ${book}`);
    } finally { await s.close(); }
  });

  test('#6156 a claimant writes relayed: true into its own body: every seat still holds the same claim', async () => {
    const s = await seats(4);
    try {
      const claim = s.tickets.open('a');
      for (const i of [0, 1, 2, 3]) assert.ok((await s.post(i, claim(payToOf(i < 2 ? 1 : 2), { relayed: true }))).ok);
      await s.agree('relayed in the body');
      const only = s.tickets.open('b');
      await s.post(3, only(payToOf(3), { relayed: true }));
      assert.equal((await s.agree('one seat only')).length, 2);
    } finally { await s.close(); }
  });

  test('a seeded search: any order, any sender, two dishonest seats: the honest seats end with the same claims and the same list', async () => {
    const s = await seats(5);
    try {
      let seed = 6149;
      const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
      for (let run = 0; run < 12; run++) {
        const t = Date.now() - 30000 + run * 100;
        const claims = [0, 1, 2].map((c) => s.tickets.open(`search-${run}-${c}`));
        const sends = Array.from({ length: 14 }, () => {
          const claim = claims[rnd(3)], payTo = payToOf(`s${rnd(3)}`), by = [null, DISHONEST[0], DISHONEST[1]][rnd(3)];
          return [rnd(5), claim(payTo, { ...(by ? { by, atMs: t + rnd(4) } : {}), ...(rnd(2) ? { relayed: true } : {}) })];
        });
        // some at once, some one after another
        for (let k = 0; k < sends.length; k += 1 + rnd(4)) await Promise.all(sends.slice(k, k + 1 + rnd(3)).map(([i, body]) => s.post(i, body)));
        for (const [i, body] of sends) if (rnd(3) === 0) await s.post(i, body);
        await s.agree(`run ${run} (seed 6149)`);
      }
    } finally { await s.close(); }
  });

  test('a seat that was down when a claim came takes it from the asker\'s request and signs: the fallback pays the player', async () => {
    const s = await seats(4);
    try {
      const a = s.tickets.open('a'), b = s.tickets.open('b'), w = holders(s);
      await missing(s, 1, async () => { await s.post(0, a(payToOf(1))); await s.post(0, b(payToOf(2))); });
      assert.equal(s.bookOf(1).length, 0, 'seat 1 missed both');
      paid(await w.fallback(0), payToOf(1), payToOf(2));
      assert.equal(w.asked[1][0], 'signs', 'the seat that was down');
      assert.equal(s.bookOf(1).length, 2);
    } finally { await s.close(); }
  });

  test('the later payout: two seats were down, and the escrow pays the claim once they read it off the request', async () => {
    const s = await seats(4);
    try {
      const a = s.tickets.open('a'), w = holders(s);
      await s.post(0, a(payToOf(1)));
      await s.quiet();
      paid(await w.fallback(0), payToOf(1));
      const late = s.tickets.open('late');
      await missing(s, 1, () => missing(s, 2, () => s.post(0, late(payToOf(2)))));
      s.cuts.add('0>1'); s.cuts.add('0>2'); s.cuts.add('3>1'); s.cuts.add('3>2');
      w.clear();
      paid(await w.payout(0), payToOf(2));
      assert.equal(s.bookOf(2).length, 2);
    } finally { await s.close(); }
  });

  test('a holder that missed the claim the escrow cannot cover takes it too, and pays no later one past it', async () => {
    const s = await seats(4, { settleMs: 300 });   // the claim after it is one every holder requires
    try {
      const w = holders(s), a = s.tickets.open('a'), x = s.tickets.open('x'), big = s.tickets.open('big', 2_000_000_000n), c = s.tickets.open('c');
      await s.post(0, a(payToOf(1)));
      await s.quiet();
      paid(await w.fallback(0), payToOf(1));
      await s.post(0, x(payToOf(2)));
      await missing(s, 1, () => missing(s, 2, async () => { await wait(5); await s.post(0, big(payToOf(3))); }));
      await wait(5);
      await s.post(0, c(payToOf(4)));
      await s.quiet();
      w.clear();
      const tx = await w.payout(0);
      paid(tx, payToOf(2));
      assert.ok(!tx.outputs.includes(payToOf(4)), 'the claim after the one that does not fit waits');
      assert.deepEqual([1, 2, 3].map((i) => w.asked[i][0]), ['signs', 'signs', 'signs']);
    } finally { await s.close(); }
  });

  test('a holder that missed the claim the fallback paid, and did not sign it, signs the next payout', async () => {
    const s = await seats(4);
    try {
      const w = holders(s), a = s.tickets.open('a'), b = s.tickets.open('b');
      // every holder has read the start
      await w.read();
      await missing(s, 1, () => s.post(0, a(payToOf(1))));
      w.down.add(1);
      paid(await w.fallback(0), payToOf(1));
      w.down.clear(); w.down.add(3);   // now 1 is needed
      await s.post(0, b(payToOf(2)));
      await s.quiet();
      w.clear();
      paid(await w.payout(0), payToOf(2));
      assert.equal(w.asked[1][0], 'signs');
    } finally { await s.close(); }
  });

  test('a claim the asker missed: the holders do not sign, pass it on, and the asker\'s next ask pays it', async () => {
    const s = await seats(4, { settleMs: 300 });
    try {
      const a = s.tickets.open('a'), b = s.tickets.open('b'), w = holders(s);
      await s.post(1, a(payToOf(1)));
      await s.quiet();
      await missing(s, 0, () => s.post(1, b(payToOf(2))));
      assert.equal(s.bookOf(0).length, 1, 'the asker missed it');
      assert.equal(await w.fallback(0), null);
      for (const i of [1, 2, 3]) assert.match(w.asked[i][0], /^this seat holds a claim your list leaves out or has worse \(ticket [0-9a-f]{16}\)$/);
      await s.quiet();
      assert.equal(s.bookOf(0).length, 2, 'the asker has it now');
      paid(await w.fallback(0), payToOf(1), payToOf(2));
    } finally { await s.close(); }
  });

  test('a dishonest seat shows every holder a better claim just before it is asked: the list is signed all the same', async () => {
    const s = await seats(4, { settleMs: 60000 });
    try {
      const a = s.tickets.open('a'), b = s.tickets.open('b'), w = holders(s);
      const t = Date.now() - 20000;
      await s.post(0, a(payToOf(1), { by: DISHONEST[0], atMs: t }));
      await s.post(0, b(payToOf(2), { by: DISHONEST[0], atMs: t + 10 }));
      await s.quiet();
      // the asker cannot hear the holders: what they are shown reaches it too late for this ask
      for (const j of [1, 2, 3]) s.cuts.add(`${j}>0`);
      const late = s.tickets.open('late');
      for (const j of [1, 2, 3]) { await s.post(j, b(payToOf(2), { by: DISHONEST[1], atMs: t - j })); await s.post(j, late(payToOf(3), { by: DISHONEST[1], atMs: t - 100 })); }
      assert.notDeepEqual(s.bookOf(1), s.bookOf(0), 'the holders hold what the asker does not');
      paid(await w.fallback(0), payToOf(1), payToOf(2));
      assert.deepEqual(w.asked.slice(1).map((x) => x[0]), ['signs', 'signs', 'signs']);
    } finally { await s.close(); }
  });

  test('a dishonest asker gets no payTo and no time signed that the claim key and a census seat have not', async () => {
    const s = await seats(2);
    try {
      const a = s.tickets.open('a');
      await s.post(0, a(payToOf(1)));
      await s.quiet();
      const hooks = s.all[1].d.servedFileHooks, held = hooks.payoutOf(PROOF, ESCROW_MSAT, [], {}).claims[0];
      const forged = [{ ...held, payTo: payToOf(9) }, { ...held, stamp: { ...held.stamp, atMs: held.stamp.atMs - 5000 } }, { ...held, stamp: null, payTo: payToOf(9) }];
      for (const c of forged) {
        const took = await hooks.claims.take(PROOF, [c]);
        assert.equal(took.asked.size, 0, JSON.stringify(c).slice(0, 80));
        assert.ok(took.why);
        assert.deepEqual(hooks.payoutOf(PROOF, ESCROW_MSAT, [], { asked: took.asked }).due.map((d) => d.payTo), [], 'a claim new to this seat is not required of it, and none was taken on the asker\'s word');
      }
    } finally { await s.close(); }
  });
});

describe('the fee of a payout (kanban #7706)', { concurrency: true }, () => {
  /** Four holders, the fallback out, and its escrow with `sats` in it. */
  const started = async () => {
    const s = await seats(4), w = holders(s);
    await s.post(0, s.tickets.open('a')(payToOf(1)));
    await s.quiet();
    paid(await w.fallback(0), payToOf(1));
    return { s, w, sats: BigInt([...w.chain.utxo.values()].at(-1).sats) };
  };
  for (const n of [15, 40, 300]) test(`${n} players in one batch are paid by a node that relays from 1 sat/vB`, async () => {
    const { s, w } = await started();
    try {
      for (let i = 0; i < n; i++) await s.post(0, s.tickets.open(`p${i}`, 3_000_000n)(payToOf(`p${i}`)));
      await s.quiet();
      w.chain.minRate = 1;
      paid(await w.payout(0), ...Array.from({ length: n }, (_, i) => payToOf(`p${i}`)));
    } finally { await s.close(); }
  });
  test('the fallback of a hold the claims take whole pays them all, and what it keeps back for its fee covers it', async () => {
    const s = await seats(4), w = holders(s);
    try {
      const built = async (n) => { for (let i = 0; i < n; i++) await s.post(0, s.tickets.open(`f${i}`, 1_000_000n)(payToOf(`f${i}`))); await s.quiet(); return w.fallback(0); };
      paid(await built(20), ...Array.from({ length: 20 }, (_, i) => payToOf(`f${i}`)));
      const { fee, vsize } = w.chain.sent.at(-1), rate = Math.ceil(fee / vsize);
      assert.equal(fee, rate * vsize);
      assert.ok(vsize - 20 * 43 <= ROUNDLESS_FALLBACK_VB && vsize - 20 * 43 > ROUNDLESS_FALLBACK_VB - 60, `${vsize - 20 * 43} vB without the claims`);
    } finally { await s.close(); }
  });
  test('a claim that leaves less than the fee in the escrow stops nobody before it', async () => {
    const { s, w, sats } = await started();
    try {
      await s.post(0, s.tickets.open('honest')(payToOf('honest')));
      await wait(5);
      await s.post(0, s.tickets.open('hoster', (sats - 20_000n - 500n) * 1000n)(payToOf('hoster')));
      await s.quiet();
      const tx = await w.payout(0);
      paid(tx, payToOf('honest'));
      assert.ok(!tx.outputs.includes(payToOf('hoster')));
    } finally { await s.close(); }
  });
});

describe('a holder that was down for a payout (kanban #7706)', { concurrency: true }, () => {
  /** Four holders, three needed; the fallback has paid `a`. Seat 1 is down while `during` pays, and from then on seat 3 is: without seat 1 nothing is signed. */
  const wasDown = async (during, opts = {}) => {
    const s = await seats(4, { settleMs: 300, ...opts }), w = holders(s);
    await s.post(0, s.tickets.open('a')(payToOf(1)));
    await s.quiet();
    paid(await w.fallback(0), payToOf(1));
    w.down.add(1);
    await during(s, w);
    w.down.clear(); w.down.add(3); w.clear();
    return { s, w };
  };
  const next = async ({ s, w }, name) => { await s.post(0, s.tickets.open(name)(payToOf(name))); await s.quiet(); return w.payout(0); };

  test('it reads what stands in the chain and signs the next one, also after two it missed, whoever asks', async () => {
    const x = await wasDown(async (s, w) => { for (const n of ['b', 'c']) paid(await next({ s, w }, n), payToOf(n)); });
    try {
      paid(await next(x, 'd'), payToOf('d'));
      assert.equal(x.w.asked[1][0], 'signs');
      await x.s.post(0, x.s.tickets.open('e')(payToOf('e')));
      await x.s.quiet();
      paid(await x.w.payout(1, x.w.chain.tip + 6), payToOf('e'));
      const all = x.w.chain.sent.flatMap((t) => t.outputs);
      for (const n of [1, 'b', 'c', 'd', 'e']) assert.equal(all.filter((o) => o === payToOf(n)).length, 1, `${n} is paid once`);
    } finally { await x.s.close(); }
  });
  test('it holds none of the claims either: it says which payments it cannot explain, takes those claims from the next ask, and signs', async () => {
    const x = await wasDown((s, w) => missing(s, 1, async () => { for (const n of ['b', 'c']) await s.post(0, s.tickets.open(n)(payToOf(n))); await s.quiet(); paid(await w.payout(0), payToOf('b'), payToOf('c')); }));
    try {
      assert.equal(await next(x, 'd'), null);
      assert.match(x.w.asked[1][0], /missed the payout .* holds no claim for 2 of its payments/);
      const tx = await x.w.payout(0, x.w.chain.tip + 1);
      paid(tx, payToOf('d'));
      assert.ok(!tx.outputs.includes(payToOf('b')) && !tx.outputs.includes(payToOf('c')), 'nobody is paid twice');
    } finally { await x.s.close(); }
  });
  test('the claim that was paid has another payTo by now: the player\'s signature under the paid one explains it, and a made-up receipt does not', async () => {
    let b;
    const x = await wasDown(async (s, w) => {
      b = s.tickets.open('b');
      await s.post(0, b(payToOf('b')));
      await s.quiet();
      paid(await w.payout(0), payToOf('b'));
      for (const i of [0, 1, 2, 3]) await s.post(i, b(payToOf('b2'), { by: DISHONEST[0], atMs: T0 }));   // stamped earlier: it takes the place of the paid one
      await s.quiet();
    });
    try {
      assert.equal(await next(x, 'd'), null);
      const real = x.w.sends, tamper = (ask) => (ask.missed ? { ...ask, missed: { ...ask.missed, receipts: ask.missed.receipts.map((r) => ({ ...r, sig: '11'.repeat(64) })) } } : ask);
      x.w.sends = tamper;
      assert.equal(await x.w.payout(0, x.w.chain.tip + 1), null, 'not with a signature the player never made');
      x.w.sends = real;
      const tx = await x.w.payout(0, x.w.chain.tip + 1);
      paid(tx, payToOf('d'));
      assert.ok(!tx.outputs.includes(payToOf('b2')), 'the ticket is paid already');
    } finally { await x.s.close(); }
  });
  test('two tickets of one player with one payTo and one amount: it does not guess which was paid, and the other is paid once', async () => {
    const x = await wasDown(async (s, w) => {
      paid(await next({ s, w }, 'b'), payToOf('b'));
      await s.post(0, s.tickets.open('b-too')(payToOf('b'), { by: DISHONEST[0], atMs: T0 }));   // stamped before the one that was paid
      await s.quiet();
    });
    try {
      assert.equal(await x.w.payout(0), null);
      const tx = await x.w.payout(0, x.w.chain.tip + 1);
      paid(tx, payToOf('b'));
      const { start } = x.w.dbs[0].prepare('SELECT start FROM sf_payouts').get(), paidAt = (i) => x.w.runs[i].servedFile.list(start).filter((r) => x.w.chain.sent.some((t) => t.txid === r.txid)).map((r) => r.paid.map((p) => p.ticket));
      assert.deepEqual(paidAt(1), paidAt(0)); assert.equal(paidAt(1).length, 2);
      assert.equal(await x.w.payout(0), null, 'nothing is due any more');
    } finally { await x.s.close(); }
  });
  test('a reorg takes a payout back after a holder read it off the chain: it stands where the chain does', async () => {
    const x = await wasDown(async (s, w) => { paid(await next({ s, w }, 'b'), payToOf('b')); });
    try {
      const { chain } = x.w, lost = chain.sent.at(-1);
      await x.w.payout(1, chain.tip + 1);   // seat 1 reads it, one block deep
      chain.sent.pop();
      for (let i = 0; i < 40; i++) chain.utxo.delete(`${lost.txid}:${i}`);
      const from = chain.sent.at(-1), tx = parseTransaction(from.raw), at = tx.outputs.length - 1;
      chain.utxo.set(`${from.txid}:${at}`, { at: from.at, script: toHex(tx.outputs[at].script), sats: tx.outputs[at].value });
      x.w.clear();
      paid(await next(x, 'c'), payToOf('b'), payToOf('c'));
      assert.equal(x.w.asked[1][0], 'signs');
    } finally { await x.s.close(); }
  });
});

describe('what a payout may cost the claimants (spec ruling 21325, kanban #7706)', { concurrency: true }, () => {
  /** One slash whose fallback stands, four holders; `file(name, sats)` a claim every one of them holds. */
  const world = async (startFee, first = [['first', 100_000]]) => {
    const base = Date.now() - 30 * 24 * 3600e3, slash = { confirmed: base + 300e3 }, s = await seats(4, { slash, base, settleMs: 200 }), w = holders(s, { startFee });
    const file = async (...list) => { for (const [n, sats] of list) { const said = await s.post(0, s.tickets.open(n, BigInt(sats) * 1000n)(payToOf(n), { by: DISHONEST[0], atMs: Date.now() - 7200e3 })); assert.equal(said.stands, 'accepted, waiting', JSON.stringify(said)); } await s.quiet(); };
    await w.read(); assert.ok(await w.fallback(0), 'the fallback stands');
    await file(...first);
    const asks = () => w.payout(0, w.chain.tip + 6);
    return { s, w, slash, file, asks };
  };
  test('a start filed at 500 sat/vB: no payout at that rate is signed, the holders build and sign it at 100', async () => {
    const x = await world(200_000n, [['first', 500_000]]);
    try {
      const rate = (await x.w.runs[0].servedFile.contextOf(x.w.starts[0].hex)).rate;
      assert.equal(rate, 100n);
      const tx = await x.w.payout(0);
      paid(tx, payToOf('first'));
      assert.ok(tx.fee <= tx.vsize * 101, `${tx.fee} sat for ${tx.vsize} vB`);
      // an asker that builds at the start's own rate gets no signature
      const row = await x.w.runs[1].checkOther({ kind: 'served-file-payout', start: x.w.starts[0].hex, escrow: `${tx.txid}:${tx.outputs.length - 1}`, outputsId: '00'.repeat(32), atHeight: x.w.chain.tip });
      assert.equal(row.ok, false);
    } finally { await x.s.close(); }
  });
  test('a start at an ordinary rate: the payout pays that rate, and a holder whose node relays nothing so low does not sign', async () => {
    const x = await world(700n);
    try {
      x.w.chain.floors = [null, 50, 50, null];
      assert.equal(await x.w.payout(0), null, 'two of four are left, three are needed');
      assert.ok(x.w.asked.flat().some((why) => /relays nothing under 50 sat\/vB/.test(why)), JSON.stringify(x.w.asked));
      x.w.chain.floors = null;
      const tx = await x.asks(), { rate } = await x.w.runs[0].servedFile.contextOf(x.w.starts[0].hex);
      paid(tx, payToOf('first'));
      assert.ok(rate < 10n && Math.abs(tx.fee - Number(rate) * tx.vsize) <= Number(rate) * 2, `${tx.fee} sat for ${tx.vsize} vB at ${rate}`);
    } finally { await x.s.close(); }
  });
  test('40 claims of 2,000 sat cost the escrow one fee, not 40: a batch waits while its fee is over a tenth, no holder signs it, and none goes out twice in a block', async () => {
    const x = await world(700n, [['s0', 2_000]]);
    try {
      assert.equal(await x.w.payout(0), null, 'one of 2,000 waits');
      const { cur } = await x.w.runs[1].servedFile.walk(await x.w.runs[1].servedFile.contextOf(x.w.starts[0].hex));
      const said = await x.w.runs[1].checkOther({ kind: 'served-file-payout', start: x.w.starts[0].hex, escrow: cur.name, outputsId: '00'.repeat(32), atHeight: x.w.chain.tip });
      assert.match(said.why, /over a tenth of the 2000 sat/);
      const before = x.w.chain.sent.length;
      for (const from of [1, 14, 27]) {
        await x.file(...Array.from({ length: 13 }, (_, i) => [`s${from + i}`, 2_000]));
        const tx = await x.asks();
        if (!tx) continue;
        // a second one in the same block, or in the five after it
        const again = await x.w.runs[1].checkOther({ kind: 'served-file-payout', start: x.w.starts[0].hex, escrow: `${tx.txid}:${tx.outputs.length - 1}`, outputsId: '00'.repeat(32), atHeight: x.w.chain.tip });
        assert.match(again.why, /has not opened yet/);
      }
      await x.asks(); await x.asks();
      const batches = x.w.chain.sent.slice(before), n = batches.map((t) => t.outputs.filter((o) => Array.from({ length: 40 }, (_, i) => payToOf(`s${i}`)).includes(o)).length);
      for (const [i, t] of batches.entries()) assert.ok(t.fee * 10 <= n[i] * 2_000 * 1.02, `batch ${i}: ${t.fee} sat for ${n[i]} claims`);
      const left = 40 - n.reduce((a, b) => a + b, 0);
      assert.ok(batches.length <= 4, `${n}`);
      // what still waits goes out with the closing, whatever its fee
      await x.file(['tail', 2_000]);
      assert.equal(await x.asks(), null, 'alone it waits');
      x.slash.confirmed = Date.now() - 30 * 24 * 3600e3 - 700e3;
      const end = await x.asks();
      paid(end, payToOf('tail'));
      assert.equal(end.outputs.filter((o) => o.startsWith('5120')).length - 1, 1 + left, 'the closing pays all that waited');
    } finally { await x.s.close(); }
  });
});

describe('a hoster slashed on two bonds (kanban #7706)', { concurrency: true }, () => {
  const DAY = 24 * 3600e3, WINDOW = 30 * DAY, HOUR = 3600e3;
  /** Both bonds started, PROOF's first, an hour after its offence; the other offence is 55 minutes later. The first window can be moved to its end, the other's ends a day later. */
  const twoBonds = async () => {
    const base = Date.now() - WINDOW, slash = { confirmed: base + 300e3 }, second = { confirmed: base + 300e3 + DAY, offenceMs: base };
    const s = await seats(4, { slash, second, base, settleMs: 300 }), w = holders(s, { second: true });
    const stamp = { by: DISHONEST[0], atMs: Date.now() - 2 * HOUR };
    /** The holders' passes until nothing more goes out: every output paid from here on, [script, sats]. */
    const run = async (rounds = 3) => {
      const from = w.chain.sent.length;
      for (let i = 0; i < rounds; i++) { w.chain.tip += 24; await w.runs[i % 2].pass(); }
      return w.chain.sent.slice(from);
    };
    const end = () => { slash.confirmed = Date.now() - WINDOW - 700e3; second.confirmed = slash.confirmed + DAY; };
    const got = (name) => w.chain.sent.flatMap((t) => parseTransaction(t.raw).outputs).filter((o) => toHex(o.script) === payToOf(name)).map((o) => Number(o.value));
    return { s, w, slash, second, stamp, run, end, got };
  };
  test('a ticket claimed under one slash counts under the other too, whichever comes first at a seat', async () => {
    const x = await twoBonds();
    try {
      const a = x.s.tickets.open('a');
      for (const [i, order] of [[PROOF, PROOF2], [PROOF2, PROOF], [PROOF, PROOF2], [PROOF2, PROOF]].entries()) for (const slash of order) assert.equal((await x.s.post(i, a(payToOf('a'), { ...x.stamp, slash }))).ok, true);
      await x.s.quiet();
      for (const y of x.s.all) for (const slash of [PROOF, PROOF2]) assert.deepEqual(y.d.servedFileHooks.payoutOf(slash, ESCROW_MSAT, [], {}).due.map((d) => d.payTo), [payToOf('a')]);
    } finally { await x.s.close(); }
  });
  test('a ticket both slashes owe is paid by the first, once; one that only the second owes is paid by it at once', async () => {
    const x = await twoBonds();
    try {
      const a = x.s.tickets.open('a'), late = x.s.tickets.open('late', 30_000_000n, x.slash.confirmed - HOUR + 600e3);
      for (const slash of [PROOF2, PROOF]) await x.s.post(0, a(payToOf('a'), { ...x.stamp, slash }));
      assert.equal((await x.s.post(0, late(payToOf('late'), { ...x.stamp, slash: PROOF }))).ok, false, 'not live at the first offence');
      await x.s.post(0, late(payToOf('late'), { ...x.stamp, slash: PROOF2 }));
      await x.s.quiet();
      await x.run(6);
      assert.deepEqual([x.got('a'), x.got('late')], [[20_000], [30_000]]);
    } finally { await x.s.close(); }
  });
  test('claimed under the second only: it waits while the first can still pay it, at most until 6 blocks after its fallback opened, and is then paid, once', async () => {
    const x = await twoBonds();
    try {
      await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash: PROOF2 }));
      await x.s.quiet();
      await x.run(2);
      assert.deepEqual(x.got('a'), [], 'the first can still pay it');
      assert.deepEqual(x.w.runs[0].servedFile.besideSeen(PROOF2).map((e) => [e.proofHex, e.closed]), [[PROOF, false]], 'what the page is told by');
      const ask = { before: x.w.runs[0].servedFile.besideSeen(PROOF2) }, list = (o) => x.s.all[0].d.servedFileHooks.payoutOf(PROOF2, ESCROW_MSAT, [], { ...ask, ...o });
      assert.deepEqual(list({}).due, []);
      assert.match(list({ nowMs: Date.now() + 2 * DAY }).deferred, /^the closing payout waits for 1 claim/);
      await x.run(3);
      assert.deepEqual(x.got('a'), [20_000]);
    } finally { await x.s.close(); }
  });
  test('an earlier escrow that never closes: the later slash pays the shared ticket 6 blocks after the earlier one\'s fallback opened, not before', async () => {
    const x = await twoBonds();
    try {
      const [first] = x.w.starts;
      x.w.sends = (ask) => (JSON.stringify(ask).includes(first.hex) && JSON.stringify(ask).includes('served-file-payout') ? JSON.parse(JSON.stringify(ask).replace(/"outputsId":"[0-9a-f]{64}"/, `"outputsId":"${'00'.repeat(32)}"`)) : ask);
      await x.run(2);   // both fallbacks stand, and nobody has claimed
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash }));
      await x.s.quiet();
      const run = x.w.runs[0].servedFile, { firstAt } = await run.contextOf(first.hex), limit = firstAt.height + 24 - 1 + 6;
      for (; x.w.chain.tip < limit - 1;) { x.w.chain.tip++; await run.pass(); }
      assert.deepEqual(x.got('a'), [], `nothing before block ${limit}`);
      x.w.chain.tip = limit;
      await run.pass(); await run.pass();
      assert.deepEqual(x.got('a'), [20_000], 'paid once, by the later one');
    } finally { await x.s.close(); }
  });
  /** The first slash's payouts are signed by nobody while `on`: every ask for one names other outputs. */
  const firstStuck = (x, on = true) => { const { hex } = x.w.starts[0]; x.w.sends = (ask) => (on && JSON.stringify(ask).includes(hex) && JSON.stringify(ask).includes('served-file-payout') ? JSON.parse(JSON.stringify(ask).replace(/"outputsId":"[0-9a-f]{64}"/, `"outputsId":"${'00'.repeat(32)}"`)) : ask); };
  test('an own ask that nobody else signed leaves no signed row (kanban #6184)', async () => {
    const x = await twoBonds();
    try {
      await x.run(6);
      firstStuck(x);
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash }));
      await x.s.post(0, x.s.tickets.open('b')(payToOf('b'), { ...x.stamp, slash: PROOF }));
      await x.s.quiet();
      const at = x.w.chain.tip, rows = () => x.w.dbs[0].prepare('SELECT signed_at FROM sf_payouts WHERE start = ? AND sent IS NULL').all(x.w.starts[0].hex).length;
      const before = rows(), done = [];
      for (let i = 0; i < 9; i++) { x.w.chain.tip++; for (const d of await x.w.runs[0].servedFile.pass()) done.push(`${x.w.chain.tip - at}:${d.start.slice(0, 4)}:${d.ok ? 'sent' : 'unsigned'}`); }
      assert.ok(done.some((d) => d.endsWith('unsigned')), 'the first ask was made and not signed');
      assert.equal(rows(), before, 'an unsigned own ask is a signed row');
    } finally { await x.s.close(); }
  });

  const sumOf = (x, name) => x.got(name).reduce((m, v) => m + v, 0);
  test('spec 21339: a ticket claimed long after both fallbacks opened, at two escrows that both go on paying, is paid once', async () => {
    const x = await twoBonds();
    try {
      await x.run(6);   // both escrows stand open, past the limit
      x.w.chain.lag = true;   // as on a real chain: what one pass sends is in no block yet when the next slash is read in the same pass
      for (const n of ['a', 'b']) for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open(n)(payToOf(n), { ...x.stamp, slash }));
      await x.s.quiet();
      await x.run(4);
      assert.deepEqual([x.got('a'), x.got('b')], [[20_000], [20_000]]);
    } finally { await x.s.close(); }
  });
  test('spec 21339: every seat asks for both slashes at the same moment, block after block: no ticket is in two payouts, and all are paid', async () => {
    const x = await twoBonds(), names = ['a', 'b', 'c', 'd'];
    try {
      await x.run(6);
      x.w.chain.lag = true;
      for (const [i, n] of names.entries()) for (const slash of i % 2 ? [PROOF, PROOF2] : [PROOF2]) await x.s.post(i, x.s.tickets.open(n)(payToOf(n), { ...x.stamp, slash }));
      await x.s.quiet();
      for (let i = 0; i < 40 && names.some((n) => !x.got(n).length); i++) { x.w.chain.tip++; await Promise.all(x.w.runs.map((r) => r.servedFile.pass().catch(() => {}))); }
      x.w.chain.tip++;
      for (let i = 0; i < 12; i++) { x.w.chain.tip++; await x.w.runs[i % 4].servedFile.pass(); }
      assert.deepEqual(names.map((n) => x.got(n)), names.map(() => [20_000]));
    } finally { await x.s.close(); }
  });
  test('spec 21339: a ticket claimed after the earlier fallback opened waits its own 6 blocks, counted by its stamp in the chain\'s time', async () => {
    const x = await twoBonds();
    try {
      await x.run(6);
      firstStuck(x);
      const run = x.w.runs[0].servedFile, at = x.w.chain.tip, zero = Date.now() - 600e3;
      x.w.chain.timeOf = (_, h) => zero + (h - at) * 600e3;   // the tip's time is ten minutes ago, as a median time is behind
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { by: DISHONEST[0], atMs: Date.now() - 1000, slash }));
      await x.s.quiet();
      // the first block at or after the stamp is at + 1
      for (; x.w.chain.tip < at + 6;) { x.w.chain.tip++; await run.pass(); assert.deepEqual(x.got('a'), [], `block ${x.w.chain.tip - at}`); }
      x.w.chain.tip++;
      await run.pass(); await run.pass();
      assert.deepEqual(x.got('a'), [20_000]);
    } finally { await x.s.close(); }
  });
  test('spec 21339: the 6 blocks count from the earlier escrow\'s present leg, not from its fallback alone', async () => {
    const x = await twoBonds();
    try {
      await x.run(6);
      await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash: PROOF }));
      await x.s.quiet();
      const run = x.w.runs[0].servedFile;
      x.w.chain.tip++; await run.pass();
      assert.deepEqual(x.got('a'), [20_000]);
      const paidAt = x.w.chain.tip;   // its change opens 5 blocks later
      firstStuck(x);
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('b')(payToOf('b'), { ...x.stamp, slash }));
      await x.s.quiet();
      for (; x.w.chain.tip < paidAt + 10;) { x.w.chain.tip++; await run.pass(); }
      assert.deepEqual(x.got('b'), []);
      x.w.chain.tip++; await run.pass(); await run.pass();
      assert.deepEqual(x.got('b'), [20_000]);
    } finally { await x.s.close(); }
  });
  test('spec 21339: three tickets of 600,000 at two bonds of 1,000,000: each gets its 600,000, none more and none less', async () => {
    const x = await twoBonds();
    try {
      for (const n of ['a', 'b', 'c']) for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open(n, 600_000_000n)(payToOf(n), { ...x.stamp, slash }));
      await x.s.quiet();
      await x.run(5);
      assert.deepEqual(['a', 'b', 'c'].map((n) => x.got(n).length).sort(), [0, 1, 1], 'each bond covers one in full, the third waits for the end');
      x.end();
      await x.run(6);
      x.second.confirmed = Date.now() - WINDOW - 700e3;
      await x.run(3);
      assert.deepEqual(['a', 'b', 'c'].map((n) => Math.round((sumOf(x, n) - 600_000) / 10)), [0, 0, 0], `${['a', 'b', 'c'].map((n) => x.got(n))}`);
      for (const n of ['a', 'b', 'c']) assert.ok(sumOf(x, n) <= 600_000);
    } finally { await x.s.close(); }
  });
  test('spec 21339: two bonds that do not reach: the players share both, and nobody gets more than he is owed', async () => {
    const x = await twoBonds(), names = ['a', 'b', 'c', 'd'];
    try {
      for (const n of names) for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open(n, 600_000_000n)(payToOf(n), { ...x.stamp, slash }));
      await x.s.quiet();
      await x.run(5);
      x.end();
      await x.run(6);
      x.second.confirmed = Date.now() - WINDOW - 700e3;
      await x.run(3);
      const sums = names.map((n) => sumOf(x, n)), all = sums.reduce((m, v) => m + v, 0);
      assert.ok(sums.every((v) => v <= 600_000) && all > 1_990_000, `${sums}`);
    } finally { await x.s.close(); }
  });
  test('spec 21339: an earlier slash past its limit pays nothing where the later one paid in full, and the rest where it paid a part', async () => {
    const x = await twoBonds();
    try {
      await x.run(6);
      firstStuck(x);
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('full')(payToOf('full'), { ...x.stamp, slash }));
      await x.s.quiet();
      await x.run(2);
      assert.deepEqual(x.got('full'), [20_000], 'by the later one');
      for (const n of ['p', 'q']) for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open(n, 600_000_000n)(payToOf(n), { ...x.stamp, slash }));
      await x.s.quiet();
      x.second.confirmed = Date.now() - WINDOW - 700e3;   // the later one closes first
      await x.run(2);
      const part = ['p', 'q'].map((n) => sumOf(x, n));
      assert.ok(part.some((v) => v > 0) && part.some((v) => v < 600_000), `${part}`);
      firstStuck(x, false);
      await x.run(3);
      assert.deepEqual(x.got('full'), [20_000]);
      assert.deepEqual(['p', 'q'].map((n) => Math.round((sumOf(x, n) - 600_000) / 10)), [0, 0], `${['p', 'q'].map((n) => x.got(n))}`);
    } finally { await x.s.close(); }
  });
  test('spec 21339: a first fallback that comes late leaves a ticket both owe to its escrow, so its table does not pay what the second slash pays meanwhile', async () => {
    const x = await twoBonds();
    try {
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash }));
      await x.s.post(0, x.s.tickets.open('own', 30_000_000n)(payToOf('own'), { ...x.stamp, slash: PROOF }));
      await x.s.quiet();
      await x.w.read();
      x.w.chain.tip = 400 + 24 - 1 + 3;   // three blocks late
      const [before] = [x.w.chain.sent.length];
      await x.w.runs[0].pass();
      const table = x.w.chain.sent.slice(before).find((t) => t.spends.includes(`${x.w.starts[0].hex}:0`));
      assert.ok(table && !table.outputs.includes(payToOf('a')), 'the late table does not name it');
      await x.run(4);
      assert.deepEqual(x.got('a'), [20_000]);
    } finally { await x.s.close(); }
  });
  test('a hold that went back to its owner owes nobody: the second pays what it would have', async () => {
    const x = await twoBonds();
    try {
      for (const slash of [PROOF, PROOF2]) await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash }));
      await x.s.quiet();
      x.w.chain.tip = 400;
      for (const r of x.w.runs) await r.pass();   // every seat reads the starts
      x.w.chain.tip = 440;
      const [first] = x.w.starts, raw = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: fromHex(first.hex).reverse(), vout: 0, sequence: 36 }], outputs: [{ value: 999_000n, script: fromHex(payToOf('owner')) }], witnesses: [[new Uint8Array(64)]] });
      x.w.chain.utxo.delete(`${first.hex}:0`);
      x.w.chain.sent.push({ txid: toHex([...parseTransaction(raw).txid].reverse()), outputs: [payToOf('owner')], at: 440, spends: [`${first.hex}:0`], raw });
      await x.run(4);
      assert.deepEqual(x.got('a'), [20_000]);
    } finally { await x.s.close(); }
  });
  test('a holder that was down while the first slash paid signs for the second: it is told what it missed there', async () => {
    const x = await twoBonds();
    try {
      await x.run(2);                       // both fallbacks, no claim yet
      await missing(x.s, 1, async () => {
        x.w.down.add(1);
        await x.s.post(0, x.s.tickets.open('a')(payToOf('a'), { ...x.stamp, slash: PROOF }));
        await x.s.quiet();
        await x.run(2);
      });
      assert.deepEqual(x.got('a'), [20_000]);
      x.w.down.clear(); x.w.down.add(3); x.w.clear();
      await x.s.post(0, x.s.tickets.open('late', 30_000_000n, x.slash.confirmed - HOUR + 600e3)(payToOf('late'), { ...x.stamp, slash: PROOF2 }));
      await x.s.quiet();
      await x.run(4);
      assert.deepEqual(x.got('late'), [30_000]);
      assert.ok(x.w.asked[1].includes('signs'));
    } finally { await x.s.close(); }
  });
});

test('a store from before holds its claims in the old table: they count as they are, a further slash of the ticket is kept beside them, and the old tree finds the old table as it left it (kanban #7706)', () => {
  const db = openStore(':memory:');
  const c = (atMs) => ({ ticket: { id: 'aa'.repeat(32), player: 'bb'.repeat(32), amountMsat: '1000000' }, payTo: payToOf(1), sig: '00', atMs, stamp: { seat: 'cc'.repeat(32), atMs, sig: '00' }, raw: { ticket: {}, sigs: [] }, locked: { amountMsat: '0', sigs: [] } });
  db.prepare('INSERT INTO served_file_claims (ticket_id, proof_id, body, at_ms) VALUES (?, ?, ?, ?)').run('aa'.repeat(32), PROOF, JSON.stringify(c(5)), 5);
  let book = createSlashClaimBook({ db, peers: () => [] });
  assert.deepEqual(book.claims(PROOF).map((x) => x.atMs), [5]);
  assert.equal(book.take(PROOF2, c(7)).fresh, true); assert.equal(book.take(PROOF2, c(6)).fresh, false); book.take(PROOF, c(4));
  book.stop();
  book = createSlashClaimBook({ db, peers: () => [] });
  assert.deepEqual([PROOF, PROOF2].map((p) => book.claims(p).map((x) => x.atMs)), [[4], [6]], 'each slash keeps its own better claim, over a restart');
  assert.deepEqual(book.slashes(0).sort(), [PROOF, PROOF2].sort());
  assert.deepEqual({ ...db.prepare('SELECT ticket_id, proof_id, at_ms FROM served_file_claims').get() }, { ticket_id: 'aa'.repeat(32), proof_id: PROOF, at_ms: 4 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM served_file_claims').get().n, 1);
  book.stop();
});

describe('a claim the honest holders cannot judge alike', { concurrency: true }, () => {
  /** Four holders, three of whom sign, a good claim `a` and one `odd` that the seats `blind` cannot judge. */
  async function disputed(blind) {
    const s = await seats(4, { settleMs: 300, need: 3 }), w = holders(s);
    const a = s.tickets.open('a')(payToOf(1)), odd = s.tickets.open('odd')(payToOf(2));
    for (const i of blind) s.unread.add(`${i}:${odd.ticket.id}`);
    await s.post(0, a);
    await s.post(0, odd);
    await s.quiet();
    await settles(s);
    return { s, w, a, odd };
  }
  const waiting = async (s, i) => (await (await fetch(`${s.all[i].base}/slash-payout?proof=${PROOF}`)).json()).waiting;

  test('#6149 two of four cannot judge it: the other claim is paid at the second ask, and this one waits and is named', async () => {
    const { s, w, odd } = await disputed([1, 2]);
    try {
      assert.deepEqual([0, 1, 2, 3].map((i) => s.bookOf(i).length), [2, 1, 1, 2]);
      assert.equal(await w.fallback(0), null, 'the asker does not know yet');
      const tx = await w.fallback(0);
      paid(tx, payToOf(1));
      assert.ok(!tx.outputs.includes(payToOf(2)));
      assert.deepEqual(await waiting(s, 0), [{ ticket: odd.ticket.id, why: 'this claim waits: fewer holders than a payout takes can tell which seats its round had' }]);
    } finally { await s.close(); }
  });

  test('#6149 one of four cannot judge it: it signs on the words of the three others, whoever asks', async () => {
    const { s, w } = await disputed([1]);
    try {
      w.down.add(3);   // so seat 1 is needed
      assert.equal(await w.fallback(0), null);
      await s.quiet();
      assert.equal(s.bookOf(1).length, 2, 'it holds the claim now');
      paid(await w.fallback(1), payToOf(1), payToOf(2));
      assert.equal(w.asked[0].at(-1), 'signs');
    } finally { await s.close(); }
  });

  test('#6149 an asker that leaves out a claim every honest holder can judge gets no signature', async () => {
    const s = await seats(4, { settleMs: 300, need: 3 });
    try {
      const w = holders(s), a = s.tickets.open('a')(payToOf(1)), b = s.tickets.open('b')(payToOf(2));
      await s.post(1, a);
      await missing(s, 0, () => s.post(1, b));
      await settles(s);
      assert.equal(await w.fallback(0), null);
      for (const i of [1, 2, 3]) assert.match(w.asked[i][0], /^this seat holds a claim your list leaves out/);
    } finally { await s.close(); }
  });

  test('#6149 a dishonest holder that names good claims as ones it cannot judge takes none out of the list', async () => {
    const { s, w, a, odd } = await disputed([]);
    try {
      await s.all[0].d.servedFileHooks.claims.learn(PROOF, [{ unjudged: [a.ticket.id, odd.ticket.id, 'ff'.repeat(32), null] }]);
      assert.deepEqual(await waiting(s, 0), []);
      paid(await w.fallback(0), payToOf(1), payToOf(2));
    } finally { await s.close(); }
  });
});

describe('the census of a slash (spec ruling on #6149)', { concurrency: true }, () => {
  const MARKER = 400;
  /** The census at the marker: these seats of `all` (by number), the two dishonest keys and the slashed node itself. */
  const members = (all, numbers) => [...numbers.map((i) => ({ node: all[i].hex, base: all[i].base })), ...DISHONEST.map((k) => ({ node: k.hex, base: 'http://127.0.0.1:1' })), { node: SLASHED.hex, base: 'http://127.0.0.1:1' }];
  const at = (numbers) => (_, height, all) => (height === MARKER ? members(all, numbers) : []);
  const why = 'this node is not in the census of this slash - ask another seat';

  test('a seat that left after the marker stamps: every holder takes the claim and it is paid', async () => {
    const s = await seats(4, { marker: MARKER, censusAt: at([0, 1, 2, 3]) });
    try {
      // seat 0 has left: no seat lists it any more, so what it is told reaches nobody and only it sends
      for (const j of [1, 2, 3]) s.cuts.add(`${j}>0`);
      assert.equal((await s.post(0, s.tickets.open('a')(payToOf(1)))).status, 201);
      assert.equal((await s.agree('stamped by a seat that left')).length, 1);
      paid(await holders(s).fallback(1), payToOf(1));
    } finally { await s.close(); }
  });

  test('a seat that joined after the marker refuses a claim without a stamp with that reason, hands none on, and takes the stamped one', async () => {
    const s = await seats(4, { marker: MARKER, censusAt: at([0, 1, 2]) });
    try {
      const a = s.tickets.open('a');
      const refused = await s.post(3, a(payToOf(1)));
      assert.deepEqual([refused.status, refused.why], [409, why]);
      await s.quiet();
      assert.deepEqual([0, 1, 2, 3].map((i) => s.bookOf(i).length), [0, 0, 0, 0], 'nothing unstamped was handed on');
      assert.equal((await s.post(1, a(payToOf(1)))).status, 201);
      assert.equal((await s.agree('stamped elsewhere')).length, 1, 'the joined seat holds it too');
      // and no census seat takes a stamp by the seat that joined
      const late = s.tickets.open('late'), body = late(payToOf(2));
      const stamped = await s.post(0, late(payToOf(2), { by: { hex: s.all[3].hex, sk: s.all[3].d.round.identity.secret }, atMs: Date.now() }));
      assert.equal(stamped.why, 'that stamp is not by a seat of the census of this slash');
      assert.equal((await s.post(0, body)).status, 201);
    } finally { await s.close(); }
  });

  test('a stamp of the slashed key is refused at every seat, though the census at the marker names it', async () => {
    const s = await seats(4, { marker: MARKER, censusAt: at([0, 1, 2, 3]) });
    try {
      const body = s.tickets.open('a')(payToOf(1), { by: SLASHED, atMs: Date.now() - 1000 });
      for (const i of [0, 1, 2, 3]) assert.equal((await s.post(i, body)).why, 'the slashed node does not stamp claims on its own slash');
    } finally { await s.close(); }
  });

  test('four holders that read their census at different times build the same list, and one that cannot read it yet says to ask again', async () => {
    // what each seat would call its census NOW differs (a seat came, one left); the census AT THE MARKER is one
    let readable = false;
    const s = await seats(4, { marker: MARKER, censusAt: (i, height, all) => (i === 3 && !readable ? null : members(all, [0, 1, 2])) });
    try {
      for (const j of [1, 2, 3]) s.cuts.add(`${j}>0`);
      const a = s.tickets.open('a'), body = a(payToOf(1));
      const unstamped = await s.post(3, body);
      assert.deepEqual([unstamped.status, unstamped.why], [503, 'the census of this slash cannot be read here yet: ask again']);
      assert.equal((await s.post(0, body)).status, 201);
      await s.quiet();
      assert.equal(s.bookOf(3).length, 0, 'never another census in its place');
      readable = true;
      s.cuts.clear();
      // told again (a second stamp by another census seat), it reads the census now
      const b = s.tickets.open('b');
      assert.equal((await s.post(1, b(payToOf(2)))).status, 201);
      await s.quiet();
      const w = holders(s);
      paid(await w.fallback(1), payToOf(1), payToOf(2));
      assert.deepEqual(s.bookOf(3), s.bookOf(0));
      assert.deepEqual(await s.listOf(3), await s.listOf(0));
    } finally { await s.close(); }
  });

  test('GET /slash-seats names the census of the slash, never the slashed node', async () => {
    const s = await seats(4, { marker: MARKER, censusAt: at([0, 1, 2]) });
    try {
      const named = await (await fetch(`${s.all[3].base}/slash-seats?proof=${PROOF}`)).json();
      assert.deepEqual(named.seats.map((x) => x.node).sort(), [...[0, 1, 2].map((i) => s.all[i].hex), ...DISHONEST.map((k) => k.hex)].sort());
    } finally { await s.close(); }
  });
});

test('a seat with a census key reads the census of the slash at the marker height, once its key scan has passed it', async () => {
  const seat = key('census-seat'), other = key('census-other'), asked = [];
  let scanned = 399, secondIn = false;
  const censusKey = { network: 'regtest', everyMs: 1e9, tipHeight: async () => 1000, blockHashAt: async (h) => `hash-${h}`, censusEntriesAt: async (h) => { asked.push(h); return [seat.pub, other.pub, ...(secondIn ? [d.round.pubkey] : [])].map((pubkey) => ({ pubkey })); },
    scan: { scannedTo: () => scanned, standing: () => [], pass: async () => {}, readDead: async () => {} } };
  const tickets = ticketBook();
  const d = await serve(openStore(':memory:'), { port: 0, censusKey, servedFileGiven: { peers: () => [], ticketStands: (json) => tickets.stands(json),
    slashOf: () => ({ id: PROOF, node: SLASHED.hex, offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0, escrowMsat: ESCROW_MSAT, markerHeight: 400 }) } });
  try {
    const post = async () => { const r = await fetch(`http://127.0.0.1:${d.port}/slash-claim`, { method: 'POST', body: JSON.stringify(tickets.open('a')(payToOf(1))) }); return [r.status, (await r.json()).why]; };
    const named = async () => (await fetch(`http://127.0.0.1:${d.port}/slash-seats?proof=${PROOF}`)).status;
    assert.deepEqual([await post(), await named(), asked], [[503, 'the census of this slash cannot be read here yet: ask again'], 503, []]);
    scanned = 400;
    assert.deepEqual(await post(), [409, 'this node is not in the census of this slash - ask another seat']);
    assert.deepEqual([asked, (await (await fetch(`http://127.0.0.1:${d.port}/slash-seats?proof=${PROOF}`)).json()).seats.map((x) => x.node)], [[400], [seat.hex, other.hex]]);
  } finally { await d.close(); }
});

describe('the closing payout', { concurrency: true }, () => {
  const DAY = 24 * 3600e3, WINDOW = 30 * DAY;
  /** Window open while the fallback pays `a` and `b` is claimed; then its end is `ago` ms past, by every clock. */
  async function ended(ago, nowOf, { n = 4, need = 0, also = async () => {} } = {}) {
    const base = Date.now() - WINDOW, slash = { confirmed: base + 300e3 };
    const s = await seats(n, { slash, base, settleMs: 300, need }), w = holders(s, { nowOf, ...(need && { threshold: need }) });
    // both claims stamped a quarter of an hour before its end moves, so they stay inside the window
    const before = { by: DISHONEST[0], atMs: Date.now() - ago - 900e3 };
    await s.post(0, s.tickets.open('a')(payToOf(1), before));
    await s.quiet();
    paid(await w.fallback(0), payToOf(1));
    await s.post(0, s.tickets.open('b')(payToOf(2), before));
    await also(s, before);
    await s.quiet();
    slash.confirmed = Date.now() - WINDOW - ago;
    w.clear();
    return { s, w, slash, before, endMs: slash.confirmed + WINDOW };
  }
  /** The window closes at the block of the next payout: -> that height. The chain's time runs on from there, whatever the seats' clocks say. */
  const closesNext = ({ w, endMs }) => {
    const closed = w.chain.tip + 24;
    w.chain.timeAt = (height) => endMs + (height - closed) * 600e3;
    return closed;
  };
  const TOO_FEW = 'fewer holders than a payout takes can tell which seats its round had';
  const WAITS = `this claim waits: ${TOO_FEW}`, LEFT_OUT = `left out of the closing payout: ${TOO_FEW}`;
  const waitingAt = async (s, i) => (await (await fetch(`${s.all[i].base}/slash-payout?proof=${PROOF}`)).json()).waiting;

  test('is not signed before the window\'s end plus four minutes by the holder\'s own clock, and is after it', async () => {
    const soon = await ended(60e3);
    try {
      assert.equal(await soon.w.payout(0), null, 'the chain says the window is over; a claim taken just before may not be everywhere yet');
      assert.deepEqual(soon.w.asked.slice(1).map((x) => x.length), [0, 0, 0], 'no holder was even asked');
    } finally { await soon.s.close(); }
    const late = await ended(10 * 60e3);
    try {
      paid(await late.w.payout(0), payToOf(2));
      assert.deepEqual([1, 2, 3].map((i) => late.w.asked[i][0]), ['signs', 'signs', 'signs']);
    } finally { await late.s.close(); }
  });

  test('a fast clock at the asker does not close early: every holder says it waits', async () => {
    const { s, w } = await ended(60e3, (i) => (i === 0 ? () => Date.now() + 3600e3 : Date.now));
    try {
      assert.equal(await w.payout(0), null);
      for (const i of [1, 2, 3]) assert.match(w.asked[i][0] || '', /^the closing payout waits until .* by this seat's clock$/);
    } finally { await s.close(); }
  });

  test('#7706 claims for more than the escrow holds: the closing pays each its share less the fee, and the hoster\'s bond is spent to the end', async () => {
    const more = await ended(600e3, () => Date.now, { also: async (s, before) => { for (const n of [3, 4]) await s.post(0, s.tickets.open(`big${n}`, 980_000_000n)(payToOf(n), before)); } });
    try {
      more.w.chain.minRate = 1;
      paid(await more.w.payout(0, closesNext(more) + 6), payToOf(2), payToOf(3), payToOf(4));
    } finally { await more.s.close(); }
  });

  test('#6149 one claim has three of the five words a payout needs: the rest is paid, and 144 blocks after the window closed the closing goes out without it, named', async () => {
    let odd;
    const { s, w, slash, endMs } = await ended(10 * 60e3, undefined, { n: 7, need: 5, also: async (all, before) => {
      odd = all.tickets.open('odd')(payToOf(3), before);
      for (const i of [1, 2, 3, 4]) all.unread.add(`${i}:${odd.ticket.id}`);
      await all.post(0, odd);
    } });
    try {
      const closed = closesNext({ w, endMs });
      assert.equal(await w.payout(0, closed), null, 'the asker does not know yet');
      assert.deepEqual((await waitingAt(s, 0)).map((c) => c.ticket), [odd.ticket.id]);
      w.clear();
      assert.equal(await w.payout(0, closed + 143), null);
      assert.deepEqual(w.asked.map((x) => x.length), Array(7).fill(0), 'the asker waits by itself');
      const tx = await w.payout(0, closed + 144);
      paid(tx, payToOf(2));
      assert.ok(!tx.outputs.includes(payToOf(3)));
      slash.confirmed -= DAY;   // the day is over by the seats' clocks too
      assert.deepEqual(await waitingAt(s, 0), [{ ticket: odd.ticket.id, why: LEFT_OUT }]);
    } finally { await s.close(); }
  });

  test('#6149 two claims too few can judge wait one day together, also where the second comes up at its end', async () => {
    const odd = [];
    const file = async (all, name, payTo, before) => {
      const claim = all.tickets.open(name)(payTo, before);
      for (const i of [1, 2]) all.unread.add(`${i}:${claim.ticket.id}`);
      odd.push(claim.ticket.id);
      assert.ok((await all.post(0, claim)).ok);
    };
    const { s, w, slash, before, endMs } = await ended(10 * 60e3, undefined, { need: 3, also: (all, at) => file(all, 'odd', payToOf(3), at) });
    try {
      const closed = closesNext({ w, endMs });
      assert.equal(await w.payout(0, closed), null);
      await file(s, 'odd2', payToOf(4), before);
      await s.quiet();
      await settles(s);
      assert.equal(await w.payout(0, closed + 143), null);
      assert.deepEqual((await waitingAt(s, 0)).map((c) => c.ticket), [odd[0]], 'nobody was asked about the second yet');
      assert.equal(await w.payout(0, closed + 144), null, 'the holders name the second');
      const tx = await w.payout(0, closed + 144);
      paid(tx, payToOf(2));
      assert.ok(![3, 4].some((n) => tx.outputs.includes(payToOf(n))));
      slash.confirmed -= DAY;
      assert.deepEqual((await waitingAt(s, 0)).map((c) => [c.ticket, c.why]).sort(), odd.map((id) => [id, LEFT_OUT]).sort());
    } finally { await s.close(); }
  });

  test('#6149 from the window\'s end until that day is over such a claim reads as waiting, and only then as left out', async () => {
    let odd;
    const { s, w, slash } = await ended(10 * 60e3, undefined, { need: 3, also: async (all, before) => {
      odd = all.tickets.open('odd')(payToOf(3), before);
      for (const i of [1, 2]) all.unread.add(`${i}:${odd.ticket.id}`);
      await all.post(0, odd);
    } });
    const reads = async () => {
      const list = await (await fetch(`${s.all[0].base}/slash-payout?proof=${PROOF}&ticket=${odd.ticket.id}`)).json();
      assert.notEqual(list.reservesMsat, null, 'the window is over');
      return [list.waiting.map((c) => c.why), list.claims.map((c) => c.state)];
    };
    try {
      assert.equal(await w.payout(0), null, 'the asker learns that too few can judge it');
      assert.deepEqual(await reads(), [[WAITS], ['waiting']]);
      slash.confirmed -= DAY - 11 * 60e3;
      assert.deepEqual(await reads(), [[WAITS], ['waiting']], 'a minute before the day is over');
      slash.confirmed -= 2 * 60e3;
      assert.deepEqual(await reads(), [[LEFT_OUT], ['left out']]);
    } finally { await s.close(); }
  });

  test('#6149 a holder does not sign the closing list before that day is over, however early the asker\'s chain says so', async () => {
    let odd;
    const { s, w, endMs } = await ended(10 * 60e3, undefined, { need: 3, also: async (all, before) => {
      odd = all.tickets.open('odd')(payToOf(3), before);
      for (const i of [1, 2]) all.unread.add(`${i}:${odd.ticket.id}`);
      await all.post(0, odd);
    } });
    try {
      const closed = closesNext({ w, endMs }), honest = w.chain.timeAt;
      await w.payout(0, closed);
      await s.all[3].d.servedFileHooks.claims.learn(PROOF, [{ unjudged: [odd.ticket.id] }]);
      w.clear();
      w.chain.timeOf = (i, height) => honest(i === 0 ? height + 144 : height);
      await w.payout(0, closed + 100);
      assert.match(w.asked[3][0], /^the closing payout waits for a claim too few holders can judge, until 144 blocks after the claims window closed$/);
    } finally { await s.close(); }
  });
});

describe('the reads of a slash', { concurrency: true }, () => {
  test('a reorg that moves the marker moves the height every holder keeps for the slash', async () => {
    const s = await seats(2);
    try {
      const w = holders(s);
      await w.read();
      const heightAt = () => w.dbs.map((db) => db.prepare('SELECT height FROM slash_holds').get().height);
      const [was] = heightAt();
      w.entries[0].hold.height = was + 3;
      w.chain.tip += 3;
      await w.read();
      assert.deepEqual(heightAt(), [was + 3, was + 3]);
    } finally { await s.close(); }
  });
});

describe('what one request may make a holder do', { concurrency: true }, () => {
  test('a holder signs neither a fallback nor a payout whose request names a ticket twice, though the outputs are its own', async () => {
    const s = await seats(4);
    try {
      let twice = true;
      const w = holders(s, { sends: (ask) => (twice && ask.claims ? { ...ask, claims: [...ask.claims, ...ask.claims] } : ask) });
      const refused = () => [1, 2, 3].map((i) => w.asked[i].at(-1));
      await s.post(0, s.tickets.open('a')(payToOf(1)));
      await s.quiet();
      assert.equal(await w.fallback(0), null);
      assert.deepEqual(refused(), Array(3).fill('the request names a ticket twice'));
      twice = false;
      paid(await w.fallback(0), payToOf(1));
      await s.post(0, s.tickets.open('b')(payToOf(2)));
      await s.quiet();
      twice = true;
      w.clear();
      assert.equal(await w.payout(0), null);
      assert.deepEqual(refused(), Array(3).fill('the request names a ticket twice'));
    } finally { await s.close(); }
  });

  test('a claim the door already holds is answered without its ticket being read again; another payTo is read', async () => {
    const s = await seats(2);
    try {
      const a = s.tickets.open('a');
      await s.post(0, a(payToOf(1), { by: DISHONEST[0], atMs: Date.now() - 1000 }));
      await s.quiet();
      const held = { slash: PROOF, ...JSON.parse(s.all[1].d.round.db.prepare('SELECT body FROM served_file_claims').get().body) };
      const before = s.tickets.read;
      const again = await s.post(1, held);
      assert.deepEqual([again.status, again.ticket, s.tickets.read - before], [200, held.ticket.id, 0]);
      const other = await s.post(1, { ...held, payTo: payToOf(2) });
      assert.equal(other.why, 'the claim is not signed by that ticket\'s claim key');
    } finally { await s.close(); }
  });

  test('a request that names a ticket twice is refused before any claim is read, and so is one longer than a payout carries', async () => {
    const s = await seats(2);
    try {
      await s.post(0, s.tickets.open('a')(payToOf(1)));
      await s.quiet();
      const hooks = s.all[1].d.servedFileHooks, held = hooks.payoutOf(PROOF, ESCROW_MSAT, [], {}).claims[0];
      for (const named of [[held, held], [held, { ...held, payTo: payToOf(2) }]]) {
        const took = await hooks.claims.take(PROOF, named);
        assert.deepEqual([took.refused, took.why, took.asked.size], [true, 'the request names a ticket twice', 0]);
      }
      const many = await hooks.claims.take(PROOF, Array.from({ length: 2002 }, (_, i) => ({ ...held, id: String(i) })));
      assert.deepEqual([many.refused, many.why], [true, 'the request carries more claims than a payout does']);
      const other = await hooks.claims.take(PROOF, [{ ...held, id: 'ff'.repeat(32), payTo: payToOf(3) }]);
      assert.equal(other.why && other.asked.size === 0, true, 'a claim is taken under its own ticket only');
    } finally { await s.close(); }
  });

  test('a claim of dust is in no list and in no request, and takes no room from the claims after it', async () => {
    const s = await seats(2, { settleMs: 300 });
    try {
      const dust = s.tickets.open('dust', 200_000n), good = s.tickets.open('good');
      await s.post(0, dust(payToOf(1)));
      await wait(5);
      await s.post(0, good(payToOf(2)));
      await s.quiet();
      await settles(s);
      const list = s.all[0].d.servedFileHooks.payoutOf(PROOF, ESCROW_MSAT, [], {});
      assert.deepEqual(list.due.map((d) => d.payTo), [payToOf(2)]);
      assert.deepEqual(list.claims.map((c) => c.payTo), [payToOf(2)]);
    } finally { await s.close(); }
  });

  test('1,500 claims: one payout pays 1,000 and is not the closing one, its request stays under the door\'s 8 MiB, and no piece of a holder\'s check holds the loop 100 ms', async () => {
    const s = await seats(2);
    try {
      const open = Array.from({ length: 1500 }, (_, n) => s.tickets.open(`many-${n}`, 500_000n));
      const at0 = Date.now() - 30000;
      for (let n = 0; n < open.length; n += 50) await Promise.all(open.slice(n, n + 50).map((c, j) => s.post(0, c(payToOf(n + j), { by: DISHONEST[0], atMs: at0 + n + j }))));
      await s.quiet();
      const [a, b] = s.all.map((x) => x.d.servedFileHooks);
      const list = a.payoutOf(PROOF, ESCROW_MSAT, [], {});
      assert.equal(list.due.length, 1000);
      assert.equal(list.reservesMsat, null);
      const bytes = JSON.stringify(list.claims).length;
      assert.ok(bytes < 8 * 1024 * 1024, `${bytes} bytes`);
      // a holder that holds none of them
      const c = await seats(1);
      try {
        for (let n = 0; n < 1500; n++) c.tickets.open(`many-${n}`, 500_000n);
        // the processor time the check itself uses in one turn of the loop: the other cases of this file work on the same thread (kanban #7739)
        const cpu = ownCpu();
        let checking = true, before = 0;
        const hold = { cpuMs: 0 };
        const turn = () => { hold.cpuMs = Math.max(hold.cpuMs, cpu.ms - before); before = cpu.ms; if (checking) setImmediate(turn); };
        setImmediate(turn);
        const hooks = c.all[0].d.servedFileHooks;
        const request = list.claims.map((x) => ({ ...x }));
        const t0 = performance.now();
        const took = await cpu.run(() => hooks.claims.take(PROOF, request)).finally(cpu.stop);
        const first = performance.now() - t0;
        checking = false; turn();
        assert.equal(took.asked.size, request.length, 'the holder took them all');
        console.log(`6149 measured: ${request.length} claims in a request, ${bytes} bytes; a holder that had none took ${took.asked.size} in ${Math.round(first)} ms, ${Math.round(cpu.ms)} of processor time, longest hold ${Math.round(hold.cpuMs)} (${took.why})`);
        const times = [];
        for (let i = 0; i < 3; i++) { const from = process.threadCpuUsage(); b.payoutOf(PROOF, ESCROW_MSAT, [], {}); const used = process.threadCpuUsage(from); times.push(Math.round((used.user + used.system) / 1000)); }
        console.log(`6149 measured: the list of 1,500 claims built in ${times.join(', ')} ms of processor time`);
        assert.ok(hold.cpuMs < 100, `the check held the loop for ${Math.round(hold.cpuMs)} ms of processor time`);
        assert.ok(Math.min(...times) < 100, `a list takes ${times} ms of processor time`);
      } finally { await c.close(); }
    } finally { await s.close(); }
  });
});

test('the cost of passing on: messages between 7 seats for 100 claims a player files at every seat, and for 1,000 variants of one claim', async () => {
  const real = globalThis.fetch;
  let messages = 0;
  // between the seats: the sends to the two dishonest keys, where nothing answers, are not counted
  globalThis.fetch = (url, init) => { if (String(url).endsWith('/slash-claim') && !String(url).startsWith('http://127.0.0.1:1/') && !init?.byClient) messages++; return real(url, init); };
  let s;
  try {
    s = await seats(7);
    const send = (i, body) => fetch(`${s.all[i].base}/slash-claim`, { method: 'POST', body: JSON.stringify(body), byClient: true }).then((r) => r.arrayBuffer());
    for (let c = 0; c < 100; c++) { const claim = s.tickets.open(`cost-${c}`), body = claim(payToOf(c)); await Promise.all(s.all.map((_, i) => send(i, body))); }
    await s.agree('100 claims');
    const honest = messages;
    await s.quiet();
    assert.equal(messages, honest, 'the passing on has ended');
    // each seat tells its 6 peers of a claim once, and once more for what it learnt within the gap after that
    assert.ok(honest <= 100 * 7 * 6 * 2.5, `${honest} messages for 100 claims`);

    messages = 0;
    const one = s.tickets.open('variants'), t = Date.now() - 20000, start = Date.now();
    for (let k = 0; k < 1000; k += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => send(0, one(payToOf(`v${k + j}`), { by: DISHONEST[0], atMs: t - k - j }))));
    await s.agree('1,000 variants');
    const took = Date.now() - start;   // to the books at rest: the gap between two passes bounds the messages over this time
    console.log(`6149 measured: ${honest} messages for 100 claims at 7 seats, ${messages} for 1,000 variants of one claim over ${took} ms`);
    assert.ok(messages <= 7 * 6 * (Math.ceil(took / 1000) + 1), `${messages} messages for 1,000 variants over ${took} ms`);
  } finally { globalThis.fetch = real; await s?.close(); }
});

test('a real pocket ticket is passed on with only what counts in it: its fields, and each seat\'s signature once', async () => {
  const got = [];
  const sink = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push(JSON.parse(b)); res.end('{}'); }); });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  const d = await serve(openStore(':memory:'), { port: 0, servedFileGiven: { peers: () => [{ node: DISHONEST[0].hex, base: `http://127.0.0.1:${sink.address().port}` }],
    slashOf: () => ({ id: PROOF, node: SLASHED.hex, offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0, escrowMsat: ESCROW_MSAT }) } });
  try {
    const signers = Array.from({ length: 7 }, (_, i) => key(`round-seat-${i}`));
    const contract = encodeRoundContract({ ...contractFor(signers.map((k) => k.pub), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42 });
    const rid = roundId(decodeRoundContract(contract));
    const get = d.round.get.bind(d.round);
    d.round.get = (id) => (toHex(id) === toHex(rid) ? { contract } : get(id));
    const player = key('real-player'), payTo = payToOf(1);
    const ticket = { hoster: SLASHED.pub, round: rid, player: player.pub, claimKey: player.pub, amountMsat: 20_000_000n, expiryMs: BigInt(T0 + 3600e3), issuedMs: BigInt(T0 - 7200e3) };
    const id = pocketTicketId(ticket);
    const sigs = signers.slice(0, 5).map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(id, k.sk)) }));
    const r = await fetch(`http://127.0.0.1:${d.port}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: PROOF, payTo,
      sig: toHex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), player.sk)), ticket: { ...pocketTicketToJson(ticket), padding: 'x'.repeat(20000) },
      sigs: [{ seat: sigs[0].seat, sig: '00'.repeat(64) }, ...sigs, ...sigs, { seat: DISHONEST[1].hex, sig: '11'.repeat(64) }] }) });
    assert.equal(r.status, 201, await r.text());
    for (let i = 0; i < 50 && !got.length; i++) await wait(100);
    assert.deepEqual(got[0].ticket, pocketTicketToJson(ticket));
    assert.deepEqual(got[0].sigs, sigs);
    assert.equal(pocketTicketStands(pocketTicketFromJson(got[0].ticket), got[0].sigs, { seats: signers.map((k) => k.pub), need: 5, verify: (a, b, c) => schnorr.verify(a, b, c) }).ok, true);
  } finally { await d.close(); sink.close(); }
});

/** A protocol 42 round of seven seats, and a ticket of it with those seats' signatures as a claim body names it. */
function realRound(tag, hoster = SLASHED) {
  const signers = Array.from({ length: 7 }, (_, i) => key(`${tag}-seat-${i}`));
  const contract = encodeRoundContract({ ...contractFor(signers.map((k) => k.pub), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42 });
  const rid = roundId(decodeRoundContract(contract));
  const player = key(`${tag}-player`), payTo = payToOf(1);
  const ticket = { hoster: hoster.pub, round: rid, player: player.pub, claimKey: player.pub, amountMsat: 20_000_000n, expiryMs: BigInt(T0 + 3600e3), issuedMs: BigInt(T0 - 7200e3) };
  const id = pocketTicketId(ticket);
  const sigs = signers.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(id, k.sk)) }));
  const claim = (named = sigs.slice(0, 5)) => JSON.stringify({ slash: PROOF, payTo, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), player.sk)), ticket: pocketTicketToJson(ticket), sigs: named });
  return { signers, contract, rid, sigs, claim };
}
/** A door that holds no round of its own, its peers the given ones. */
async function bareSeat(peers, options = {}) {
  const d = await serve(openStore(':memory:'), { port: 0, ...options, servedFileGiven: { peers,
    slashOf: () => ({ id: PROOF, node: SLASHED.hex, offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0, escrowMsat: ESCROW_MSAT }) } });
  return { d, post: async (body) => { const r = await fetch(`http://127.0.0.1:${d.port}/slash-claim`, { method: 'POST', body }); return { status: r.status, ...(await r.json()) }; } };
}

describe('a real pocket ticket at a seat without its round', { concurrency: true }, () => {
  /** What answers at the signers' base: the bytes given for GET /round, and how often it was asked. */
  async function door(bytes) {
    const asked = [];
    const server = createServer((req, res) => { if (req.url.startsWith('/round?')) asked.push(req.url); res.writeHead(bytes ? 200 : 404); res.end(bytes ? Buffer.from(bytes) : ''); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { asked, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
  }

  const drawn = (d, t) => { d.roster.committeeFor = () => ({ ok: true, committee: t.signers.map((k) => ({ pubkey: k.pub })) }); };

  test('it asks a census seat that signed for the round, and takes the claim', async () => {
    const t = realRound('fetched'), signer = await door(t.contract);
    const s = await bareSeat(() => t.signers.map((k) => ({ node: k.hex, base: signer.base })));
    drawn(s.d, t);
    try {
      const r = await s.post(t.claim());
      assert.equal(r.status, 201, r.why);
      assert.equal(signer.asked.length, 1);
    } finally { await s.d.close(); signer.close(); }
  });

  test('the peer\'s copy names no seats: a ticket the drawn committee did not sign stays refused, whatever nodes the copy lists', async () => {
    const t = realRound('forged'), dishonest = t.signers[6];
    const fake = Array.from({ length: 4 }, (_, i) => key(`forged-${i}`));
    const nodes = [dishonest, ...fake].map((k) => k.pub);
    const copy = encodeRoundContract({ ...decodeRoundContract(t.contract), nodes, gameVerifySlots: nodes.length, settlementSlots: nodes.length });
    const relisted = encodeRoundContract({ ...decodeRoundContract(t.contract), nodes });
    for (const served of [relisted, copy]) {
      const signer = await door(served);
      const s = await bareSeat(() => [{ node: dishonest.hex, base: signer.base }]);
      s.d.roster.committeeFor = () => ({ ok: true, committee: t.signers.slice(0, 6).concat(key('forged-honest')).map((k) => ({ pubkey: k.pub })) });
      const id = pocketTicketId(pocketTicketFromJson(JSON.parse(t.claim()).ticket));
      const sigs = [dishonest, ...fake].map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(id, k.sk)) }));
      try {
        assert.equal((await s.post(t.claim(sigs))).status, 409);
        assert.equal(signer.asked.length, 1);
      } finally { await s.d.close(); signer.close(); }
    }
  });

  test('another round in its place is not taken, a seat that has none is not asked again at once, and no signature of a census seat asks nobody', async () => {
    // (another census height: another round. Other nodes alone would be the same round, 2026.0.2)
    const t = realRound('refused'), wrong = await door(encodeRoundContract({ ...decodeRoundContract(t.contract), censusHeight: 900001 })), none = await door(null);
    const bases = [wrong.base, none.base];
    const s = await bareSeat(() => t.signers.map((k, i) => ({ node: k.hex, base: bases[i % 2] })));
    try {
      drawn(s.d, t);
      for (let again = 0; again < 2; again++) assert.equal((await s.post(t.claim())).status, 409);
      assert.deepEqual([wrong.asked.length, none.asked.length], [3, 2], 'the five signers once each: at most three a claim, none twice within a minute');
      const before = wrong.asked.length + none.asked.length;
      const stranger = realRound('unsigned');
      assert.equal((await s.post(stranger.claim(stranger.sigs.slice(0, 5)))).status, 409, 'signed by keys that are no census seat here');
      assert.equal((await s.post(t.claim(t.sigs.map((x) => ({ seat: x.seat, sig: '00'.repeat(64) }))))).status, 409);
      assert.equal(wrong.asked.length + none.asked.length, before);
    } finally { await s.d.close(); wrong.close(); none.close(); }
  });

  test('a round of a series is taken only as a series held here derives it: its id names the series and the index alone', async () => {
    const t = realRound('series');
    const template = seriesTemplate({ ...decodeRoundContract(t.contract), blockTicks: 4920 }, seriesIndexAt(NETWORK_ID_REGTEST, Date.now()) + 3);   // not running yet: no round of it is written
    const derived = { ...seriesRound(template, 700), nodes: t.signers.map((k) => k.pub) };
    const rid = roundId(derived), ticket = { ...pocketTicketFromJson(JSON.parse(t.claim()).ticket), round: rid };
    const sigs = t.signers.slice(0, 5).map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(pocketTicketId(ticket), k.sk)) }));
    const body = JSON.stringify({ ...JSON.parse(t.claim()), ticket: pocketTicketToJson(ticket), sigs });
    const run = async (served, series) => {
      const signer = await door(encodeRoundContract(served));
      const s = await bareSeat(() => t.signers.map((k) => ({ node: k.hex, base: signer.base })), { series, plugins: HOSTED });
      drawn(s.d, t);
      try { return [(await s.post(body)).status, signer.asked.length > 0]; } finally { await s.d.close(); signer.close(); }
    };
    assert.equal(toHex(roundId({ ...derived, censusHeight: 900001 })), toHex(rid), 'the id does not see the change');
    assert.deepEqual(await run(derived, [template]), [201, true]);
    assert.deepEqual(await run({ ...derived, censusHeight: 900001 }, [template]), [409, true], 'not what the series derives');
    assert.deepEqual(await run(derived, []), [409, true], 'a series not held here');
  });

  test('two signatures of a seat are read and no more: a claim cannot hold the loop with signatures that do not count', async () => {
    const t = realRound('junk'), s = await bareSeat(() => []);
    s.d.round.get = () => ({ contract: t.contract });
    try {
      const junk = { seat: t.signers[0].hex, sig: '00'.repeat(64) };
      assert.equal((await s.post(t.claim([junk, junk, ...t.sigs.slice(0, 5)]))).status, 409, 'the third signature of that seat is not read: four count');
      assert.equal((await s.post(t.claim([junk, ...t.sigs.slice(0, 5)]))).status, 201);
    } finally { await s.d.close(); }
  });
});

describe('the round of a ticket a seat only heard', () => {
  const DAY = 86400e3;
  /** A seat that holds one round and heard one of its tickets, running for another hour. */
  function heardSeat({ holds = true } = {}) {
    let now = T0;
    const db = openStore(':memory:'), round = new Round(db, () => now), t = realRound('kept');
    const columns = db.prepare('PRAGMA table_info(rounds)').all().filter((x) => x.notnull && x.dflt_value === null).map((x) => x.name);
    const names = [...new Set(['round_id', 'contract', 'opened_ms', ...columns])];
    if (holds) db.prepare(`INSERT INTO rounds (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => ({ round_id: t.rid, contract: t.contract, opened_ms: T0 })[n] ?? 0));
    const hear = (seat, id = 7) => round.hearPocketTicket({ hoster: SLASHED.pub, roundId: t.rid, player: b32(8), id: b32(id), amountMsat: 20_000_000n, expiryMs: T0 + 3600e3, seat });
    const held = () => !!db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(t.rid);
    const prune = (days) => { pruneUnusedRounds({ db, nowMs: T0 + days * DAY }); return held(); };
    const marks = () => db.prepare('SELECT COUNT(*) AS n FROM pocket_rounds').get().n;
    /** A day on, other gossip comes: the seat drops its heard rows that expired, as a seat does (round.js hearPocketTicket). */
    const later = () => { now = T0 + DAY; round.hearPocketTicket({ hoster: SLASHED.pub, roundId: b32(5), player: b32(8), id: b32(6), amountMsat: 1n, expiryMs: T0 + 2 * DAY, seat: 'ab'.repeat(32) }); };
    return { db, hear, later, prune, marks, contract: t.contract };
  }

  test('it is kept while that ticket can be claimed, 61 days past its expiry, and goes after', () => {
    const s = heardSeat();
    s.hear('ab'.repeat(32));
    s.later();
    const shown = () => s.db.prepare('SELECT COUNT(*) AS n FROM pocket_locks_shown').get().n;
    s.db.prepare('INSERT INTO pocket_locks_shown (round_id, player, amount_msat) VALUES (?, ?, ?)').run(roundId(decodeRoundContract(s.contract)), b32(8), '20000000');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_heard WHERE round_id = ?').get(roundId(decodeRoundContract(s.contract))).n, 0, 'the heard row is gone');
    assert.deepEqual([2, 29, 60].map((d) => [s.prune(d), shown()]), [[true, 1], [true, 1], [true, 1]]);
    assert.deepEqual([s.prune(63), shown()], [false, 0], 'what another seat showed of a lock goes with its round');
    assert.equal(s.marks(), 0);
    console.log(`6149 measured: a kept round is its contract of ${s.contract.length} bytes and a mark of one row`);
  });

  test('gossip of a round the seat does not hold leaves nothing, and one seat marks no more rounds than its cap', () => {
    const none = heardSeat({ holds: false });
    none.hear('ab'.repeat(32));
    assert.equal(none.marks(), 0);
    const s = heardSeat(), full = 'cd'.repeat(32), insert = s.db.prepare('INSERT INTO pocket_rounds (round_id, until_ms, seat) VALUES (?, ?, ?)');
    s.db.exec('BEGIN');
    for (let i = 0; i < POCKET_ROUNDS_PER_SEAT; i++) { const id = Buffer.alloc(32); id.writeUInt32BE(i); insert.run(id, T0 + 70 * DAY, full); }
    s.db.exec('COMMIT');
    const t0 = performance.now();
    s.hear(full);
    console.log(`6149 measured: a mark at a seat's cap of ${POCKET_ROUNDS_PER_SEAT} rounds refused in ${Math.round(performance.now() - t0)} ms`);
    assert.equal(s.marks(), POCKET_ROUNDS_PER_SEAT);
    s.hear('ef'.repeat(32));
    assert.equal(s.marks(), POCKET_ROUNDS_PER_SEAT + 1, 'another seat\'s gossip still marks it');
  });
});

/**
 * A round of protocol 42 whose seven seats are the first `inRound` of four real seats and scripted ones, a player's ticket of it at the slashed hoster, and the
 * four as holders of its claim. A scripted seat of `says` answers POST /pocket-locked with that amount in msat (null: it is silent); with `learns`
 * it signs a larger amount shown to it. `fed` is what the federation holds: "txid:index" of an outpoint -> a contract id; one in `hung` it answers for only at the close.
 * `table` true: the round is number 20 of a table (rock-paper-scissors) whose series every seat holds. `need` as in `seats`.
 */
/**
 * `seats` holders of the census key that run a seat, `inRound` of them on the round, and `others` that hold a share and answer nothing: the two dishonest
 * keys first. `need` shares of all of them say that a claim is real.
 */
async function lockedWorld({ inRound = 2, says = Array(5).fill(0n), learns = false, closesMs = T0 - 1000, settleMs = 300, slash = { confirmed: T0 }, table = false, need = 0, name = 'locked', seats: n = 4, others = 0 } = {}) {
  const all = [], cuts = new Set(), fed = new Map(), hung = new Set(), releases = [], heldSeries = [], asks = { federation: 0, words: 0 };
  const scripted = says.map((_, i) => key(`${name}-scripted-${i}`)), amounts = [...says];
  const port = { arenaStatus: async (o) => { asks.federation++; const at = `${toHex(o.txid)}:${o.outIdx}`, id = fed.get(at); if (hung.has(at)) await new Promise((r) => { releases.push(r); }); return { blockCount: 100, stored: id ? { contractId: id } : null }; } };
  let contract, certs = () => null;   // certs(i) { cert, index } what scripted seat i hands over as the round's seating
  const server = createServer((req, res) => {
    let b = ''; req.on('data', (x) => { b += x; }); req.on('end', () => {
      const say = (status, body) => { res.writeHead(status); res.end(body); }, asked = /^\/(\d)\/([a-z-]+)/.exec(req.url);
      if (!asked) return say(404, '');   // not for these seats: the cases run side by side, and a port one has let go of is soon another's (kanban #8422)
      const [, at, door] = asked, i = Number(at);
      if (door === 'round') return contract ? say(200, Buffer.from(contract)) : say(404, '');
      if (door === 'seating') { const c = certs(i); return c ? say(200, JSON.stringify({ cert: toHex(c.cert), index: c.index })) : say(404, ''); }
      if (door !== 'pocket-locked' || amounts[i] === null) return say(503, '');
      asks.words++;
      const o = JSON.parse(b);
      if (learns && o.shown && BigInt(o.shown.amountMsat) > amounts[i]) amounts[i] = BigInt(o.shown.amountMsat);
      return say(200, JSON.stringify({ ok: true, seat: scripted[i].hex, amountMsat: String(amounts[i]), sig: wordOf(scripted[i], amounts[i]).sig }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const scriptedAt = (i) => `http://127.0.0.1:${server.address().port}/${i}`;
  const census = (i = -1) => [...all.filter((_, j) => j !== i).map((s) => ({ node: s.hex, base: s.base })), ...scripted.map((k, j) => ({ node: k.hex, base: scriptedAt(j) }))];
  for (let i = 0; i < n; i++) {
    const d = await serve(openStore(':memory:'), { port: 0, ...(table && { series: heldSeries, plugins: HOSTED }), servedFileGiven: { claimSettleMs: settleMs, lockedRetryMs: 300, portOf: () => port,
      ...(need && { bearersOf: () => [{ shares: new Map([...all, ...[...DISHONEST, key('silent-holder')].slice(0, others)].map((s) => [s.hex, 1])), need }] }),
      censusAt: () => census(), peers: () => census(i).filter((p) => !cuts.has(`${i}>${all.findIndex((s) => s.hex === p.node)}`)),
      slashOf: (p) => (p === PROOF ? { id: PROOF, node: SLASHED.hex, offenceMs: slash.confirmed - 3600e3, slashMs: slash.confirmed, confirmedMs: slash.confirmed, escrowMsat: ESCROW_MSAT } : null) } });
    all.push({ d, hex: toHex(d.round.pubkey), base: `http://127.0.0.1:${d.port}`, sk: d.round.identity.secret, pub: d.round.pubkey });
  }
  const seated = [...all.slice(0, inRound), ...scripted].slice(0, 7);
  const base = { ...contractFor(seated.map((k) => k.pub), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, entryCloseMs: BigInt(closesMs) };
  // a series not running yet, and handed over only now, so that no seat writes its rounds
  const template = table && seriesTemplate({ ...base, gameId: RPS_TABLE }, seriesIndexAt(NETWORK_ID_REGTEST, Date.now()) + 3);
  if (table) heldSeries.push(template);
  contract = encodeRoundContract(table ? { ...seriesRound(template, 20), nodes: base.nodes } : base);
  const c = decodeRoundContract(contract), rid = roundId(c);
  const draw = (keys) => { for (const x of all) x.d.roster.committeeFor = (id) => (table || toHex(id) === toHex(rid) ? { ok: true, committee: keys.slice(0, 7).map((k) => ({ pubkey: k.pub })), drawn: keys.map((k) => ({ pubkey: k.pub })) } : { ok: false }); };
  draw(seated);
  const player = key(`${name}-player`), networkId = c.networkId;
  const wordOf = (k, msat, over = {}) => ({ seat: k.hex, sig: toHex(schnorr.sign(pocketLockedDigest({ networkId, round: rid, player: player.pub, amountMsat: msat, ...over }), k.sk)) });
  /** Seat `k`'s word on `msat` with the lock it shows for it, signed by `k`; `over` another player. */
  const shownBy = (k, msat, lock, over = {}) => ({ ...wordOf(k, msat, over), amountMsat: String(msat), lock, lockSig: toHex(schnorr.sign(pocketLockShownDigest({ networkId, round: rid, player: player.pub, amountMsat: msat, lock, ...over }), k.sk)) });
  const statement = (msat, by = seated.slice(-5), over) => ({ amountMsat: String(msat), sigs: by.map((k) => wordOf(k, msat, over)) });
  const putRound = (i) => {
    const db = all[i].d.round.db, cols = db.prepare('PRAGMA table_info(rounds)').all().filter((x) => x.notnull && x.dflt_value === null).map((x) => x.name);
    const names = [...new Set(['round_id', 'contract', 'opened_ms', ...cols])];
    db.prepare(`INSERT INTO rounds (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => ({ round_id: rid, contract, opened_ms: T0 })[n] ?? 0));
  };
  for (let i = 0; i < inRound; i++) putRound(i);
  /** A player's entry of `msat` with the Arena lock it names, as this round's seats verify one; `by` the key that signed the entry (null: nobody). */
  const lockOf = (msat, { of = player, by = of, inRid = rid, tag = 'lock' } = {}) => {
    const { seatKeys, threshold } = namedClaimKeys(c), stakePoint = secp256k1.getPublicKey(key(`${tag}-point`).sk, true), outpoint = { txid: key(`${tag}-tx`).pub, outIdx: 0n };
    const entry = encodeEntryContract({ roundId: inRid, playerPubkey: of.pub, sessionPubkey: b32(4), stakeMsat: msat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, stakeCommitment: b32(5), vssSharesRef: b32(6), worldSecret: b32(9),
      stakePoint, feePreimage: b32(0), stakeLockOutpoint: outpoint, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), federationId: c.federationId });
    const fields = { ...arenaLockFor({ kind: 'stake', entry: decodeEntryContract(entry), roundId: inRid, seatKeys, threshold, amountMsat: msat, imageBytes: stakePoint }), expiration: 1144, fallbackAfter: fallbackAfterFor(1144, 3, 144) };
    const eid = entryId(decodeEntryContract(entry)), playerSig = by && schnorr.sign(pocketEntryDigest(eid), by.sk);
    return { entry, eid, fields, outpoint, playerSig, id: toHex(arenaLockContractId(fields)), shown: { entry: toHex(entry), ...(by && { playerSig: toHex(playerSig) }), stake: arenaLockFieldsToJson(fields), fee: null } };
  };
  const enter = (i, l, locked = true) => {
    const { round } = all[i].d;
    round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(l.eid, rid, l.entry, T0);
    if (l.playerSig) round.db.prepare('INSERT INTO entry_proofs (entry_id, proof) VALUES (?, ?)').run(l.eid, Uint8Array.from([...new Uint8Array(64), ...l.playerSig]));
    if (locked) round.putStakeLock({ entryId: l.eid, roundId: rid, outpoint: l.outpoint, fields: l.shown.stake, contractId: l.id, atMs: T0 });
  };
  const holdAtFederation = (l) => fed.set(`${toHex(l.outpoint.txid)}:0`, l.id);
  const ticket = { hoster: SLASHED.pub, round: rid, player: player.pub, claimKey: player.pub, amountMsat: 20_000_000n, expiryMs: BigInt(closesMs), issuedMs: BigInt(T0 - 7200e3) };
  const payTo = payToOf(name), tid = pocketTicketId(ticket);
  const claim = (extra = {}, by = seated.slice(-5)) => ({ slash: PROOF, payTo, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), player.sk)), ticket: pocketTicketToJson(ticket),
    sigs: by.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(tid, k.sk)) })), ...extra });
  /** Another player's ticket of the round, as a claim that comes with the statement of what it locked. */
  const claimOfAnother = (tag, lockedMsat) => {
    const p = key(tag), t = { ...ticket, player: p.pub, claimKey: p.pub }, id = pocketTicketId(t), to = payToOf(tag), by = seated.slice(-5);
    return { payTo: to, body: { slash: PROOF, payTo: to, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo: to }), p.sk)), ticket: pocketTicketToJson(t),
      sigs: by.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(id, k.sk)) })), locked: statement(lockedMsat, by, { player: p.pub }) } };
  };
  const json = async (i, path, body) => { const r = await fetch(`${all[i].base}${path}`, body && { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const post = (i, body) => json(i, '/slash-claim', body);
  const views = () => Promise.all(all.map(async (_, i) => { const l = await json(i, `/slash-payout?proof=${PROOF}`); return { due: l.due.map((x) => `${x.payTo.slice(4, 10)} ${x.msat}`), waiting: l.waiting }; }));
  /** Waits until every seat shows the same, for longer than the gap between two passes, and answers it. */
  const agree = async (want = () => true) => {
    let was = '', since = Date.now();
    for (const end = Date.now() + 15000; Date.now() < end; await wait(100)) {
      const v = await views(), is = JSON.stringify(v);
      if (is !== was) { was = is; since = Date.now(); } else if (Date.now() - since > 1300 && want(v[0])) break;
    }
    const v = await views();
    for (let i = 1; i < n; i++) assert.deepEqual(v[i], v[0], `seat ${i} shows another list than seat 0`);
    return v[0];
  };
  const close = async () => { for (const r of releases) r(); await Promise.all(all.map((s) => s.d.close())); server.close(); };
  return { all, seated, scripted, amounts, cuts, fed, hung, asks, contract, rid, template, ticketId: toHex(tid), claimOfAnother, player, payTo, draw, wordOf, shownBy, statement, lockOf, enter, holdAtFederation, claim, json, post, agree, views, close, setCert: (cert) => { certs = () => ({ cert, index: 0 }); }, setCerts: (of) => { certs = of; } };
}
/** Seat `i` cannot tell any more which seats a round had. */
const blind = (w, i) => { w.all[i].d.roster.committeeFor = () => ({ ok: false }); };
/** A game whose rounds sit at tables (known-games.js): a table's seats are drawn once and seated again by check-ins. */
const RPS_TABLE = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
const dueOf = (w, msat) => [`${w.payTo.slice(4, 10)} ${msat}`];
/** This world's claim under a census seat's stamp, with the statement of `msat`. */
const claimAt = (w, msat, atMs = T0 + 10000, k = w.scripted[0]) => w.claim({ locked: w.statement(msat),
  stamp: { seat: k.hex, atMs, sig: toHex(schnorr.sign(slashClaimTimeDigest({ slashId: PROOF, ticketId: w.ticketId, atMs }), k.sk)) } });
/** The claim as seat `i` holds it, or null; what every seat holds as locked. */
const rowAt = (w, i) => { const r = w.all[i].d.round.db.prepare('SELECT body FROM served_file_claims WHERE ticket_id = ?').get(w.ticketId); return r ? JSON.parse(r.body) : null; };
const lockedAt = (w) => w.all.map((_, i) => rowAt(w, i)?.locked?.amountMsat ?? null);
const until = async (is, what) => { for (const end = Date.now() + 15000; Date.now() < end; await wait(50)) if (await is()) return; assert.fail(`it never came: ${what}`); };
/** The words that a claim is real: of these seats, as each answers a holder that asks, and of the two dishonest holders. */
const wordsBy = async (w, claim, seats) => [...await Promise.all(seats.map(async (i) => (await w.post(i, { ...claim, word: true })).word)),
  ...DISHONEST.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(slashClaimWordDigest({ slashId: PROOF, ticketId: w.ticketId }), k.sk)) }))];
/** Seat `i` asks the holders about the claim, as after a refusal that names it. */
const askHolders = (w, i) => w.all[i].d.servedFileHooks.claims.learn(PROOF, [{ unjudged: [w.ticketId] }]);
/** Every seat has held each of its claims, at its statement, for the settle window (300 ms): from then it requires of an asker what it holds. */
const settles = (w) => until(() => w.all.every(({ d }) => {
  const held = d.round.db.prepare('SELECT body FROM served_file_claims WHERE proof_id = ?').all(PROOF).map((r) => JSON.parse(r.body)).filter((c) => !c.void);
  const settled = d.servedFileHooks.payoutOf(PROOF, ESCROW_MSAT, [], { asked: new Map() })?.all || [];
  return held.every((c) => settled.some((x) => x.ticket.id === c.ticket.id && String(x.lockedMsat ?? '') === String(c.locked?.amountMsat ?? '')));
}), 'each claim held for the settle window at every seat');
const WORSE = /^this seat holds a claim your list leaves out or has worse/;

describe('what a claim\'s player locked (spec ruling 19517)', { concurrency: 4 }, () => {
  test('four holders, two of them outside the round: all use the statement and sign one list, though only the round\'s seats hold the entry', async () => {
    const w = await lockedWorld({ says: Array(5).fill(15_000_000n) });
    try {
      const l = w.lockOf(15_000_000n);
      for (const i of [0, 1]) w.enter(i, l);
      const filed = await w.post(2, w.claim());
      assert.equal(filed.status, 201, filed.why);
      assert.match(filed.waits, /^this claim waits until a threshold/);
      assert.deepEqual((await w.agree((v) => v.due.length)), { due: dueOf(w, 5_000_000), waiting: [] });
      paid(await holders(w).fallback(3), w.payTo);
    } finally { await w.close(); }
  });

  test('a ticket that is locked whole claims nothing at every holder, and does not hold up the others\' payout', async () => {
    const w = await lockedWorld({ says: Array(5).fill(20_000_000n) });
    try {
      const l = w.lockOf(20_000_000n);
      for (const i of [0, 1]) w.enter(i, l);
      for (const i of [0, 1, 2, 3]) await w.post(i, w.claim());
      const other = w.claimOfAnother('locked-whole-other', 0n), due = [`${other.payTo.slice(4, 10)} 20000000`];
      assert.equal((await w.post(1, other.body)).status, 201);
      await w.agree((v) => !v.waiting.length && v.due.length);
      for (const i of [0, 1, 2, 3]) assert.deepEqual([(await w.post(i, w.claim())).status, (await w.views())[i]], [409, { due, waiting: [] }]);
      const tx = await holders(w).fallback(2);
      paid(tx, other.payTo);
      assert.ok(!tx.outputs.includes(w.payTo), 'and nothing to the player that lost nothing');
    } finally { await w.close(); }
  });

  test('a stranger\'s entry under the player\'s key without a lock takes nothing from the claim', async () => {
    const w = await lockedWorld();
    try {
      for (const i of [0, 1]) w.enter(i, w.lockOf(20_000_000n), false);
      await w.post(0, w.claim());
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000));
    } finally { await w.close(); }
  });

  test('a stranger\'s real lock that refunds to the player\'s key takes nothing from the claim, unsigned or signed by the stranger; the player\'s own does', async () => {
    const w = await lockedWorld();
    try {
      const forged = key('locked-stranger'), about = { round: toHex(w.rid), player: w.player.hex };
      for (const [n, by] of [null, forged].entries()) {
        const l = w.lockOf(20_000_000n, { by, tag: `strangers-${n}` });
        for (const i of [0, 1]) w.enter(i, l);
        w.holdAtFederation(l);
        // and a dishonest seat of the round shows it as the player's
        const k = w.scripted[n], word = await w.json(0, '/pocket-locked', { ...about, shown: w.shownBy(k, 20_000_000n, l.shown) });
        assert.deepEqual([word.status, word.amountMsat], [200, '0']);
      }
      assert.equal(w.asks.federation, 0, 'nobody asks a federation about them');
      await w.post(2, w.claim());
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000), 'paid in full');
      w.enter(0, w.lockOf(15_000_000n, { tag: 'his-own' }));
      assert.equal((await w.json(0, '/pocket-locked', about)).amountMsat, '15000000', 'his own lock of less counts beside them');
    } finally { await w.close(); }
  });

  test('THE LIMIT: three seats state 20,000 and two state 0, two are silent: no amount has five, the claim is paid nothing at the close and named as left out', async () => {
    const slash = { confirmed: T0 }, w = await lockedWorld({ inRound: 0, says: [20_000n, 20_000n, 20_000n, 0n, 0n, null, null], slash, name: 'split' });
    try {
      await w.post(2, w.claim());
      const v = await w.agree();
      assert.deepEqual([v.due, v.waiting.length], [[], 1]);
      slash.confirmed = T0 - 30 * 86400e3 - 600e3;
      const list = await w.json(1, `/slash-payout?proof=${PROOF}&ticket=${w.ticketId}`);
      assert.match(list.waiting[0].why, /^left out of the closing payout/);
      assert.deepEqual([list.due, list.claims], [[], [{ ticket: w.ticketId, state: 'left out' }]]);
    } finally { await w.close(); }
  });

  test('two statements, 0 and 20,000: 20,000 counts at every holder, whichever each was shown and in whichever order', async () => {
    const w = await lockedWorld({ says: Array(5).fill(null) });
    try {
      for (const [i, msat] of [[0, 0n], [1, 0n], [2, 20_000n], [3, 20_000n], [2, 0n]]) assert.ok((await w.post(i, w.claim({ locked: w.statement(msat) }))).ok);
      assert.deepEqual((await w.agree()).due, dueOf(w, 19_980_000));
    } finally { await w.close(); }
  });

  test('four of seven seats silent: the claim waits, is named, holds nobody up; a seat back in time gets it paid', async () => {
    const w = await lockedWorld({ says: [0n, null, null, null, null] });
    try {
      await w.post(2, w.claim());
      const waits = await w.agree();
      assert.deepEqual([waits.due, waits.waiting.length], [[], 1]);
      assert.match(waits.waiting[0].why, /^this claim waits until a threshold/);
      const asked = w.asks.words;
      const stateAt = async (i) => (await w.json(i, `/slash-payout?proof=${PROOF}&ticket=${w.ticketId}`)).claims;
      assert.deepEqual(await stateAt(0), [{ ticket: w.ticketId, state: 'waiting' }]);
      w.amounts[1] = 0n; w.amounts[2] = 0n;
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000), 'nobody filed it again');
      assert.deepEqual(await stateAt(3), [{ ticket: w.ticketId, state: 'listed' }]);
      console.log(`6149 measured: ${asked} asks answered while it waited, retries every 0.3 s here`);
    } finally { await w.close(); }
  });

  // the window has just ended: a seat goes on asking for SLASH_CLOSE_WAIT_MS after it, and for good stops only then (kanban #7739)
  test('four of seven seats silent until the close: the claim is left out of the closing list and named; a seat back before the closing payout gets it paid', async () => {
    const slash = { confirmed: T0 };
    const w = await lockedWorld({ says: [0n, null, null, null, null], slash });
    try {
      await w.post(2, w.claim());
      assert.equal((await w.agree((v) => v.waiting.length)).waiting.length, 1);
      const day = 86400e3;
      slash.confirmed = Date.now() - 30 * day - 30e3;
      for (const i of [0, 1, 2, 3]) {
        const list = await w.json(i, `/slash-payout?proof=${PROOF}&ticket=${w.ticketId}`);
        assert.match(list.waiting[0].why, /^left out of the closing payout/);
        assert.deepEqual([list.due, list.reservesMsat, list.claims], [[], String(ESCROW_MSAT), [{ ticket: w.ticketId, state: 'left out' }]], 'the closing list pays nobody and all of it to the reserves');
        assert.ok(schnorr.verify(fromHex(list.sig), slashPayoutDigest({ slashId: PROOF, due: [], reservesMsat: ESCROW_MSAT }), fromHex(list.signer)), 'signed so');
      }
      // a retry falls due while the window is shut: without this the chain's time is back before any seat looked (kanban #7828)
      const heard = w.asks.words;
      await until(() => w.asks.words > heard, 'a seat asked again while the claim was left out');
      slash.confirmed = T0;
      w.amounts[1] = 0n; w.amounts[2] = 0n;
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000), 'the seats stopped asking once the claim was left out');
    } finally { await w.close(); }
  });

  test('a claim filed before the entry close waits for it: no seat signs what was locked while locks can still come', async () => {
    const w = await lockedWorld({ closesMs: Date.now() + 6000 });
    try {
      const word = await w.json(0, '/pocket-locked', { round: toHex(w.rid), player: w.player.hex });
      assert.equal(word.status, 409); assert.match(word.why, /signed after its entry close/);
      await w.post(0, w.claim());
      assert.equal(w.asks.words, 0);
      assert.equal((await w.views())[0].waiting.length, 1);
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000));
    } finally { await w.close(); }
  });

  test('some seats verified the lock and some did not: those shown it ask the federation, and all sign the larger amount', async () => {
    const w = await lockedWorld({ says: [15_000_000n, 15_000_000n, 0n, null, null], learns: true });
    try {
      const l = w.lockOf(15_000_000n);
      w.enter(0, l); w.holdAtFederation(l);
      await w.post(1, w.claim());
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 5_000_000));
      assert.equal((await w.json(1, '/pocket-locked', { round: toHex(w.rid), player: w.player.hex })).amountMsat, '15000000', 'the seat that had no lock');
      assert.equal(w.all[1].d.round.stakeLock(l.eid), null, 'and the round\'s settlement does not see it');
      const kept = w.all[1].d.round.db.prepare('SELECT until_ms FROM pocket_rounds WHERE round_id = ?').get(w.rid);
      assert.ok(kept && kept.until_ms > Date.now() + 60 * 24 * 3600e3, 'nobody entered that round here: it stays with what was shown, as long as a claim can come (kanban #6563)');
    } finally { await w.close(); }
  });

  test('THE LIMIT: two seats silent, some without the lock and the lock gone from the federation: the claim waits and is paid neither in full nor by a guess', async () => {
    const w = await lockedWorld({ says: [15_000_000n, 15_000_000n, 0n, null, null] });
    try {
      w.enter(0, w.lockOf(15_000_000n));
      await w.post(1, w.claim());
      const v = await w.agree();
      assert.deepEqual([v.due, v.waiting.length], [[], 1]);
    } finally { await w.close(); }
  });

  test('THE ASSUMPTION: two dishonest seats of the round get no statement of a lock that is not there, nor of another player\'s or another round\'s', async () => {
    const w = await lockedWorld();
    try {
      const liars = w.scripted.slice(0, 2), about = { round: toHex(w.rid), player: w.player.hex };
      const other = key('locked-other'), theirs = w.lockOf(20_000_000n, { of: other, tag: 'theirs' }), elsewhere = w.lockOf(20_000_000n, { inRid: b32(0x77), tag: 'elsewhere' }), refunded = w.lockOf(20_000_000n, { tag: 'refunded' });
      w.holdAtFederation(theirs); w.holdAtFederation(elsewhere);
      // the other player's lock under an entry of this player that names it
      const his = { ...decodeEntryContract(theirs.entry), playerPubkey: w.player.pub };
      const borrowed = { ...theirs.shown, entry: toHex(encodeEntryContract(his)), playerSig: toHex(schnorr.sign(pocketEntryDigest(entryId(his)), w.player.sk)) };
      // each shown by another seat: a seat whose lock failed is not asked about for a minute
      for (const [n, lock] of [theirs.shown, elsewhere.shown, borrowed, refunded.shown].entries()) for (const i of [0, 1]) {
        const k = w.scripted[n];
        const word = await w.json(i, '/pocket-locked', { ...about, shown: w.shownBy(k, 20_000_000n, lock) });
        assert.deepEqual([word.status, word.amountMsat], [200, '0']);
      }
      assert.equal(w.asks.federation, 2, 'the refunded lock alone is one of this player in this round, and the federation has it no more');
      // what they can sign: theirs, theirs again, honest words over other things
      const honest = w.seated.filter((k) => !liars.includes(k)), msat = 20_000_000n;
      const forged = [w.statement(msat, [...liars, ...liars, liars[0]]), { amountMsat: String(msat), sigs: [...w.statement(msat, liars).sigs, ...w.statement(0n, honest).sigs] },
        ...[{ player: other.pub }, { round: b32(0x77) }, { networkId: b32(0x78) }].map((over) => ({ amountMsat: String(msat), sigs: [...w.statement(msat, liars).sigs, ...w.statement(msat, honest, over).sigs] })),
        { amountMsat: String(msat), sigs: [...liars, ...honest].map((k) => ({ seat: k.hex, sig: w.claim({}, [k]).sigs[0].sig })) },
        w.statement(msat, w.seated.slice(-4)), w.statement(msat, [1, 2, 3, 4, 5].map((n) => key(`locked-stranger-${n}`)))];
      for (const locked of forged) assert.ok((await w.post(3, w.claim({ locked }))).ok);
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000));
    } finally { await w.close(); }
  });

  test('#6149 a larger statement that reached every other holder a moment ago is required of the asker at once: it reads it off the refusal and is paid at the next ask, and nobody signs with less than they hold', async () => {
    // a settle window of a minute: no holder has held the larger statement that long
    const w = await lockedWorld({ settleMs: 60000, says: Array(5).fill(null) });
    try {
      await w.post(0, w.claim({ locked: w.statement(0n) }));
      await w.agree();
      const run = holders(w);
      for (const j of [1, 2, 3]) w.cuts.add(`${j}>0`);
      for (const j of [1, 2, 3]) assert.ok((await w.post(j, w.claim({ locked: w.statement(5_000_000n) }))).ok);
      assert.deepEqual((await w.views()).map((v) => v.due), [20, 15, 15, 15].map((n) => dueOf(w, n * 1_000_000)), 'only the asker has not heard of it');
      assert.equal(await run.fallback(0), null, 'no list that pays 20,000 sats where three holders hold 5,000 of them as locked');
      assert.deepEqual(run.asked.slice(1).map((x) => WORSE.test(x[0])), [true, true, true]);
      assert.deepEqual((await w.views())[0].due, dueOf(w, 15_000_000), 'nobody can pass it on to the asker: it took the larger statement from the refusal');
      paid(await run.fallback(0), w.payTo);
      assert.deepEqual(run.asked.slice(1).map((x) => x.at(-1)), ['signs', 'signs', 'signs']);
      const hooks = w.all[1].d.servedFileHooks, held = hooks.payoutOf(PROOF, ESCROW_MSAT, [], {}).claims[0];
      assert.equal((await hooks.claims.take(PROOF, [{ ...held, locked: { ...held.locked, amountMsat: '7' } }])).why, 'what a claim says was locked is not signed by its round\'s seats');
    } finally { await w.close(); }
  });

  test('seven holders, two of them on the round: all read the statement alike and five sign one list', async () => {
    const w = await lockedWorld({ seats: 7, says: Array(5).fill(15_000_000n), name: 'seven' });
    try {
      const l = w.lockOf(15_000_000n);
      for (const i of [0, 1]) w.enter(i, l);
      assert.equal((await w.post(6, w.claim())).status, 201);
      assert.deepEqual((await w.agree((v) => v.due.length)), { due: dueOf(w, 5_000_000), waiting: [] });
      const run = holders(w, { threshold: 5 });
      paid(await run.fallback(4), w.payTo);
      assert.deepEqual(run.asked.filter((_, i) => i !== 4).map((x) => x[0]), Array(6).fill('signs'));
    } finally { await w.close(); }
  });
  test('a stranger has no lock looked up at a federation, and gets no word from a seat that is not on the round', async () => {
    const w = await lockedWorld();
    try {
      const l = w.lockOf(15_000_000n), about = { round: toHex(w.rid), player: w.player.hex }, stranger = key('stranger');
      w.holdAtFederation(l);
      const shown = (k, over, lock = l.shown) => ({ ...w.shownBy(k, 15_000_000n, lock), ...over });
      for (const s of [shown(stranger), shown(w.scripted[0], { sig: w.wordOf(stranger, 15_000_000n).sig })]) assert.equal((await w.json(0, '/pocket-locked', { ...about, shown: s })).amountMsat, '0');
      assert.equal(w.asks.federation, 0);
      assert.equal((await w.json(2, '/pocket-locked', about)).status, 409);
      const lost = w.lockOf(15_000_000n, { tag: 'lost' });
      await w.json(0, '/pocket-locked', { ...about, shown: { ...shown(w.scripted[0]), lock: lost.shown } });
      assert.equal(w.asks.federation, 0, 'a seat\'s own word, shown with a lock it did not sign');
      for (let n = 0; n < 3; n++) await w.json(0, '/pocket-locked', { ...about, shown: shown(w.scripted[0], {}, lost.shown) });
      assert.equal(w.asks.federation, 1, 'a seat whose lock failed is not looked up again within a minute');
      const codes = await Promise.all(Array.from({ length: 80 }, () => w.json(0, '/pocket-locked', about).then((r) => r.status)));
      assert.ok(codes.filter((x) => x === 429).length >= 20, `${codes.filter((x) => x === 429).length} of 80 refused`);
      const atMs = Date.now(), ask = { to: w.all[0].hex, ...about, atMs }, by = w.scripted[0], asker = { seat: by.hex, atMs, sig: toHex(schnorr.sign(pocketLockedAskDigest(ask), by.sk)) };
      assert.equal((await w.json(0, '/pocket-locked', { ...about, asker })).status, 200, 'a census seat\'s signed ask from that same address is answered');
      assert.equal((await w.json(0, '/pocket-locked', { ...about, asker: { ...asker, seat: w.scripted[1].hex } })).status, 429, 'under another seat\'s name it is a stranger\'s');
    } finally { await w.close(); }
  });

  test('a stranger that shows a seat\'s own word again with a made-up lock costs that seat nothing: its real lock is taken at once', async () => {
    const w = await lockedWorld();
    try {
      const [seat] = w.scripted, about = { round: toHex(w.rid), player: w.player.hex }, msat = 15_000_000n, real = w.lockOf(msat), madeUp = w.lockOf(msat, { tag: 'made-up' });
      w.holdAtFederation(real);
      const word = w.shownBy(seat, msat, real.shown);
      for (const lie of [{ lock: madeUp.shown }, { lock: madeUp.shown, lockSig: undefined }, { lock: { ...real.shown, stake: madeUp.shown.stake } }])
        assert.equal((await w.json(0, '/pocket-locked', { ...about, shown: { ...word, ...lie } })).amountMsat, '0');
      assert.equal((await w.json(0, '/pocket-locked', { ...about, shown: word })).amountMsat, String(msat));
    } finally { await w.close(); }
  });

  test('a seat that shows made-up locks the federation is slow to deny takes no lookup from another seat\'s good one', async () => {
    const w = await lockedWorld();
    try {
      const [liar, honest] = w.scripted, round = toHex(w.rid), msat = 15_000_000n, asked = [];
      for (let n = 0; n < 5; n++) {
        const of = key(`made-up-${n}`), l = w.lockOf(msat, { of, tag: `made-up-${n}` });
        w.hung.add(`${toHex(l.outpoint.txid)}:0`);
        asked.push(w.json(0, '/pocket-locked', { round, player: of.hex, shown: w.shownBy(liar, msat, l.shown, { player: of.pub }) }).catch(() => null));
      }
      for (const end = Date.now() + 5000; w.asks.federation < 4 && Date.now() < end;) await wait(20);
      await wait(200);
      assert.equal(w.asks.federation, 4, 'four of its lookups at once, the fifth none');
      const good = w.lockOf(msat);
      w.holdAtFederation(good);
      assert.equal((await w.json(0, '/pocket-locked', { round, player: w.player.hex, shown: w.shownBy(honest, msat, good.shown) })).amountMsat, String(msat));
    } finally { await w.close(); }
  });
});

describe('a claim whose statement grows (spec ruling 20636)', { concurrency: 4 }, () => {
  test('#6149 a holder that holds a claim alone at a larger statement signs no list with it at a smaller one: it hands the statement back, and the others are paid', async () => {
    const w = await lockedWorld({ need: 3, says: Array(5).fill(null), name: 'alone-larger' });
    try {
      const good = w.claimOfAnother('alone-larger-good', 0n);
      await w.post(0, good.body);
      await w.agree((v) => v.due.length);
      for (const i of [2, 3]) blind(w, i);
      assert.ok((await w.post(0, claimAt(w, 0n))).ok);
      await until(() => rowAt(w, 1), 'the claim at the other seat that can judge it');
      await askHolders(w, 1);
      assert.equal(!!rowAt(w, 1).alone, true, 'two of four say that it is real: too few');
      w.cuts.add('1>0');
      assert.ok((await w.post(1, claimAt(w, 5_000_000n))).ok);
      assert.deepEqual([lockedAt(w).slice(0, 2), !!rowAt(w, 1).alone], [['0', '5000000'], true], 'the statement grew at one seat, and the claim is alone there as before');
      const run = holders(w);
      assert.equal(await run.fallback(0), null);
      assert.match(run.asked[1][0] || '', WORSE);
      assert.equal(lockedAt(w)[0], '5000000', 'the asker read the larger statement off the refusal');
      const tx = await run.fallback(0);
      paid(tx, good.payTo);
      assert.ok(!tx.outputs.includes(w.payTo), 'too few can judge it: left out, and signed at no smaller statement on the way');
    } finally { await w.close(); }
  });

  test('#6149 the holders\' words admit a claim once: a later stamp shown with them to the one holder that cannot judge it splits nobody, and a statement that grows again takes them from nobody', async () => {
    const w = await lockedWorld({ seats: 5, others: 2, need: 5, says: Array(5).fill(null), name: 'admitted' });
    try {
      const judges = [0, 1, 2, 3], early = T0 + 10000, late = T0 + 20000;
      blind(w, 4);
      assert.ok((await w.post(0, claimAt(w, 0n, late))).ok);
      await until(() => judges.every((i) => rowAt(w, i)), 'the claim at every seat that can judge it');
      // the two dishonest holders gather the words while the statement is small, and keep them to themselves
      const words = await wordsBy(w, claimAt(w, 0n, late), [0, 1, 2]);
      // the statement grows, and they have the claim stamped again, earlier
      assert.ok((await w.post(1, claimAt(w, 5_000_000n, early))).ok);
      await until(() => judges.every((i) => rowAt(w, i).atMs === early && rowAt(w, i).locked.amountMsat === '5000000'), 'the earlier claim at the larger statement at every judge');
      for (const i of judges) await askHolders(w, i);
      assert.deepEqual(judges.map((i) => !!rowAt(w, i).alone), Array(4).fill(true), 'four say that it is real, five are needed: alone at each');
      assert.ok((await w.post(4, { ...claimAt(w, 0n, late), words })).ok);
      const ended = (msat) => w.all.every((_, i) => { const c = rowAt(w, i); return c?.words?.length >= 5 && !c.alone && c.atMs === early && c.locked?.amountMsat === msat; });
      await until(() => ended('5000000'), 'the words, the earlier stamp and the larger statement at every holder');
      assert.deepEqual((await w.agree()).due, dueOf(w, 15_000_000));
      assert.ok((await w.post(1, claimAt(w, 6_000_000n, early))).ok);
      await until(() => judges.every((i) => rowAt(w, i).locked.amountMsat === '6000000'), 'the third statement at every judge');
      assert.deepEqual(judges.map((i) => [rowAt(w, i).words?.length >= 5, !!rowAt(w, i).alone]), Array(4).fill([true, false]), 'the words stay');
      await settles(w);
      const run = holders(w);
      paid(await run.fallback(0), w.payTo);
      assert.equal(run.asked[4][0], 'signs', 'the holder that cannot read the statement asked which one the others attest');
      assert.ok(ended('6000000'));
      assert.deepEqual((await w.views()).map((v) => v.due), Array(5).fill(dueOf(w, 14_000_000)));
    } finally { await w.close(); }
  });

  test('#6149 two attestations move no holder that cannot read a statement, and three do, whatever the four others say', async () => {
    const w = await lockedWorld({ others: 3, need: 5, says: Array(5).fill(null), name: 'attested' });
    try {
      blind(w, 3);
      assert.ok((await w.post(0, claimAt(w, 0n))).ok);
      await until(() => [0, 1, 2].every((i) => rowAt(w, i)), 'the claim at every seat that can judge it');
      assert.ok((await w.post(3, { ...claimAt(w, 0n), words: await wordsBy(w, claimAt(w, 0n), [0, 1, 2]) })).ok);
      await until(() => rowAt(w, 3)?.locked, 'an amount at the holder that took the claim on the words');
      assert.deepEqual([rowAt(w, 3).byWords, rowAt(w, 3).locked.amountMsat, rowAt(w, 3).locked.attests.length], [true, '0', 3]);
      for (const cut of ['0>2', '1>2', '0>3', '1>3']) w.cuts.add(cut);
      assert.ok((await w.post(0, claimAt(w, 5_000_000n))).ok);
      await until(() => rowAt(w, 1).locked.amountMsat === '5000000', 'the larger statement at the second judge');
      await settles(w);
      const run = holders(w);
      assert.equal(await run.fallback(3), null);
      assert.deepEqual([run.asked[0][0], run.asked[1][0], run.asked[2][0]].map((x) => (WORSE.test(x) ? 'hands its statement back' : x)), ['hands its statement back', 'hands its statement back', 'signs']);
      assert.equal(rowAt(w, 3).locked.amountMsat, '0', 'two attest the larger statement: that moves it nowhere');
      assert.ok((await w.post(2, claimAt(w, 5_000_000n))).ok);
      await settles(w);
      assert.equal(await run.fallback(3), null);
      assert.deepEqual([rowAt(w, 3).locked.amountMsat, rowAt(w, 3).locked.attests.length], ['5000000', 3], 'three do, each in its own refusal');
      paid(await run.fallback(3), w.payTo);
      assert.deepEqual((await w.views()).map((v) => v.due), Array(4).fill(dueOf(w, 15_000_000)));
    } finally { await w.close(); }
  });

  test('#6149 four holders that say nothing do not hold an amount down: three attest the statement, and the two that cannot read it take it and sign', async () => {
    const w = await lockedWorld({ seats: 5, others: 2, need: 5, says: Array(5).fill(null), name: 'silent-four' });
    try {
      for (const i of [3, 4]) blind(w, i);
      assert.ok((await w.post(0, claimAt(w, 5_000_000n))).ok);
      await until(() => [0, 1, 2].every((i) => rowAt(w, i)), 'the claim at every seat that can judge it');
      assert.ok((await w.post(3, { ...claimAt(w, 5_000_000n), words: await wordsBy(w, claimAt(w, 5_000_000n), [0, 1, 2]) })).ok);
      await until(() => [3, 4].every((i) => rowAt(w, i)?.locked), 'an amount at both holders that took the claim on the words');
      assert.deepEqual([3, 4].map((i) => [rowAt(w, i).byWords, rowAt(w, i).locked.amountMsat, rowAt(w, i).locked.sigs]), Array(2).fill([true, '5000000', []]));
      assert.deepEqual((await w.agree()).due, dueOf(w, 15_000_000));
      const run = holders(w, { threshold: 5 });
      paid(await run.fallback(3), w.payTo);
    } finally { await w.close(); }
  });

  test('#6149 a holder with the words and no amount names the claim as waiting, and its closing list waits the day for it as for a claim alone', async () => {
    const slash = { confirmed: T0 };
    const w = await lockedWorld({ others: 3, need: 5, says: Array(5).fill(null), slash, name: 'no-amount' });
    try {
      for (const i of [2, 3]) blind(w, i);
      assert.ok((await w.post(0, claimAt(w, 5_000_000n))).ok);
      await until(() => rowAt(w, 1), 'the claim at the second seat that can judge it');
      const silent = key('silent-holder'), third = { seat: silent.hex, sig: toHex(schnorr.sign(slashClaimWordDigest({ slashId: PROOF, ticketId: w.ticketId }), silent.sk)) };
      assert.ok((await w.post(2, { ...claimAt(w, 5_000_000n), words: [...await wordsBy(w, claimAt(w, 5_000_000n), [0, 1]), third] })).ok);
      await until(() => rowAt(w, 2)?.alone, 'the holders asked: two attest the statement, and it takes three');
      assert.deepEqual([rowAt(w, 2).byWords, rowAt(w, 2).locked ?? null], [true, null], 'no amount on two attestations, and none of its own making');
      const NO_AMOUNT = 'this seat cannot read what its round\'s seats signed as locked, and too few holders attest it';
      assert.deepEqual((await w.views())[2], { due: [], waiting: [{ ticket: w.ticketId, why: `this claim waits: ${NO_AMOUNT}` }] });
      const DAY = 86400e3, endMs = T0 + 30 * DAY, closing = (i) => w.all[i].d.servedFileHooks.payoutOf(PROOF, ESCROW_MSAT, [], { nowMs: endMs + 1 }).closing;
      assert.deepEqual([closing(2), closing(0)], [{ endMs, alone: true }, { endMs, alone: false }], 'only the holder that has it so waits the day');
      slash.confirmed = Date.now() - 31 * DAY - 60e3;
      assert.deepEqual((await w.views())[2].waiting, [{ ticket: w.ticketId, why: `left out of the closing payout: ${NO_AMOUNT}` }]);
    } finally { await w.close(); }
  });

  test('#6149 a statement that grows after a list with its claim was signed changes nothing for that payment, and stops no later one', async () => {
    const w = await lockedWorld({ says: Array(5).fill(null), name: 'grown-after' });
    try {
      assert.ok((await w.post(0, claimAt(w, 0n))).ok);
      assert.deepEqual((await w.agree((v) => v.due.length)).due, dueOf(w, 20_000_000));
      const run = holders(w);
      paid(await run.fallback(0), w.payTo);
      for (const i of [0, 1, 2, 3]) assert.ok((await w.post(i, claimAt(w, 5_000_000n))).ok);
      const other = w.claimOfAnother('grown-after-other', 0n);
      assert.equal((await w.post(1, other.body)).status, 201);
      await w.agree((v) => v.due.length === 2);
      await settles(w);
      run.clear();
      const tx = await run.payout(2);
      paid(tx, other.payTo);
      assert.ok(!tx.outputs.includes(w.payTo), 'what was paid is paid: nothing more, and nothing taken back');
      assert.deepEqual([0, 1, 3].map((i) => run.asked[i][0]), ['signs', 'signs', 'signs']);
    } finally { await w.close(); }
  });

  test('#6149 a ticket whose statement grows to the whole ticket leaves the list at every holder: its claim stands, and nothing is owed', async () => {
    const w = await lockedWorld({ need: 3, says: Array(5).fill(null), name: 'grown-whole' });
    try {
      const other = w.claimOfAnother('grown-whole-other', 0n), due = [`${other.payTo.slice(4, 10)} 20000000`];
      await w.post(0, other.body);
      await w.agree((v) => v.due.length);
      blind(w, 3);
      for (const cut of ['0>1', '0>2', '1>0', '2>0', '3>0']) w.cuts.add(cut);
      // two seats hold the whole ticket as locked, under a later stamp, and have never seen a smaller statement
      assert.equal((await w.post(1, claimAt(w, 20_000_000n, T0 + 20000))).status, 409);
      await until(() => rowAt(w, 2), 'the claim at the second of them');
      assert.ok((await w.post(0, claimAt(w, 5_000_000n))).ok);
      await askHolders(w, 0);
      await until(() => rowAt(w, 3)?.locked, 'the claim and an amount at the holder that cannot judge it');
      assert.deepEqual([lockedAt(w), rowAt(w, 0).words.length, rowAt(w, 3).byWords], [['5000000', '20000000', '20000000', '20000000'], 3, true], 'two of three attest the whole ticket');
      await settles(w);
      const run = holders(w);
      assert.equal(await run.fallback(0), null);
      for (const i of [1, 2]) assert.match(run.asked[i][0] || '', WORSE, 'the claim stands there: its statement goes back with the refusal');
      assert.equal(lockedAt(w)[0], '20000000');
      const tx = await run.fallback(0);
      paid(tx, other.payTo);
      assert.ok(!tx.outputs.includes(w.payTo));
      assert.deepEqual(run.asked.slice(1).map((x) => x.at(-1)), ['signs', 'signs', 'signs']);
      assert.deepEqual(await w.views(), Array(4).fill({ due, waiting: [] }));
    } finally { await w.close(); }
  });
});

test('a seat\'s word on a round full of strangers\' entries does not hold the loop (kanban #6149)', async () => {
  const w = await lockedWorld();
  try {
    const { round } = w.all[0].d, mine = w.lockOf(15_000_000n), entry = decodeEntryContract(mine.entry), crowd = Array.from({ length: 50 }, (_, n) => key(`crowd-${n}`).pub);
    round.db.exec('BEGIN');
    for (let n = 0; n < 3000; n++) w.enter(0, { eid: taggedHash('ARENA/test/Entry', new TextEncoder().encode(String(n))), entry: encodeEntryContract({ ...entry, playerPubkey: crowd[n % 50] }) }, false);
    w.enter(0, mine);
    round.db.exec('COMMIT');
    const times = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now(), word = await w.json(0, '/pocket-locked', { round: toHex(w.rid), player: w.player.hex });
      times.push(Math.round(performance.now() - t));
      assert.equal(word.amountMsat, '15000000');
    }
    console.log(`6149 measured: a seat's word on a round of 3,001 entries in ${times.join(', ')} ms`);
    assert.ok(Math.min(...times) < 100, `${times} ms`);
  } finally { await w.close(); }
});

describe('a round a reserve seat sat on (kanban #6149)', { concurrency: true }, () => {
  /** The seating certificate of these seats, as a protocol 42 round's seated seats sign it. */
  const certify = (w, seats, rid = w.rid) => {
    const s = { roundId: rid, role: 'settlement', seated: seats.map((k) => k.pub) };
    const seating = seatingId(s), signed = (k) => (d) => schnorr.sign(d, k.sk), present = seats.map((k) => k.pub);
    return encodeSeatingCertificate({ ...s, signatures: seats.map((k) => ({ nodePubkey: k.pub, signature: signSeatingBound(s, signed(k)) })),
      seen: [{ present, leftOut: [], signatures: seats.map((k) => ({ nodePubkey: k.pub, signature: signSeen({ roundId: rid, role: 'settlement', seating, present, leftOut: [] }, signed(k)) })) }] });
  };

  test('a ticket and a statement with the reserve\'s signature stand at every holder alike: at one without the round, by its certificate', async () => {
    const w = await lockedWorld();
    try {
      // drawn: a seat that did not come instead of the last one, which is the first reserve
      w.draw([...w.seated.slice(0, 6), key('drawn-but-absent'), w.seated[6]]);
      w.setCert(certify(w, w.seated));
      const doors = [];
      for (const i of [0, 1, 2, 3]) doors.push((await w.post(i, w.claim({ locked: w.statement(5_000_000n) }))).status);
      assert.deepEqual(doors.map((x) => x === 201 || x === 200), [true, true, true, true], String(doors));
      assert.deepEqual((await w.agree()).due, dueOf(w, 15_000_000));
      paid(await holders(w).fallback(2), w.payTo);
    } finally { await w.close(); }
  });

  test('a table seated again by a check-in: one seat that still hands the first certificate stops nobody, and every holder counts the later seat', async () => {
    const w = await lockedWorld({ table: true, name: 'table' });
    try {
      const old = key('table-seated-first'), at = (index) => roundId(seriesRound(w.template, index));
      w.draw([...w.seated.slice(0, 6), old, w.seated[6], key('table-reserve')]);
      const first = { cert: certify(w, [...w.seated.slice(0, 6), old], at(0)), index: 0 }, later = { cert: certify(w, w.seated, at(10)), index: 10 };
      // the ticket is signed by seats of both seatings, the statement needs the seat that came with the check-in
      const ticketBy = w.seated.slice(0, 5), said = { locked: w.statement(5_000_000n, w.seated.slice(-5)) };
      w.setCerts((i) => (i === 0 ? first : null));
      // no other holder hears of the claim yet: it would ask for the certificate now, get none, and ask nobody again for a minute (kanban #7739)
      for (const i of [0, 1, 3]) w.cuts.add(`2>${i}`);
      assert.ok((await w.post(2, w.claim({}, ticketBy))).ok, 'a holder without the round takes the claim');
      assert.match((await w.post(2, w.claim(said, ticketBy))).waits || '', /^this claim waits/, 'all it was handed is the first certificate');
      w.setCerts((i) => (i === 0 ? first : later));
      w.cuts.clear();
      for (const i of [3, 0, 1]) { const r = await w.post(i, w.claim(said, ticketBy)); assert.ok(r.ok && !r.waits, `seat ${i}: ${r.why || r.waits}`); }
      assert.deepEqual((await w.agree((v) => v.due.length)), { due: dueOf(w, 15_000_000), waiting: [] });
      const run = holders(w);
      paid(await run.fallback(3), w.payTo);
      assert.deepEqual([0, 1, 2].map((i) => run.asked[i][0]).filter(Boolean).filter((x) => x !== 'signs'), [], 'and nobody refuses it');
    } finally { await w.close(); }
  });

  test('a certificate the draw does not bear, or that a seated seat did not sign, seats nobody', async () => {
    for (const [what, forge] of [['strangers', (w) => certify(w, [...w.seated.slice(-2), ...Array.from({ length: 5 }, (_, i) => key(`seat-forged-${i}`))])],
      ['unsigned', (w) => { const good = certify(w, w.seated), bad = Uint8Array.from(good); bad[good.length - 1] ^= 1; return bad; }]]) {
      const w = await lockedWorld({ name: `cert-${what}` });
      try {
        w.draw([...w.seated.slice(0, 6), key('drawn-but-absent'), w.seated[6]]);
        w.setCert(forge(w));
        assert.equal((await w.post(2, w.claim())).status, 409, what);
      } finally { await w.close(); }
    }
  });
});

test('a reorg that moves the marker: a claim whose stamp is by no seat of the new census is stamped again, and every holder pays it (kanban #6149)', async () => {
  const D = DISHONEST[0];
  let at = 100;
  const s = await seats(4, { settleMs: 300, markerOf: () => at, censusAt: (i, height, all) => [...all.map((x) => ({ node: x.hex, base: x.base })), ...(height === 100 ? [{ node: D.hex, base: null }] : [])] });
  try {
    const a = s.tickets.open('a'), b = s.tickets.open('b'), w = holders(s);
    await s.post(0, b(payToOf(2)));
    for (const i of [0, 1]) for (const j of [2, 3]) s.cuts.add(`${i}>${j}`);
    assert.equal((await s.post(0, a(payToOf(1), { by: D, atMs: T0 + 5 }))).status, 201);
    await s.quiet();
    at = 101; s.cuts.clear();
    assert.equal((await s.post(2, a(payToOf(1), { by: D, atMs: T0 + 5 }))).why, 'that stamp is not by a seat of the census of this slash');
    await s.post(0, b(payToOf(2)));   // any ask reads the census again; else the minute's pass does
    const book = await s.agree('after the reorg');
    assert.equal(book.length, 2);
    assert.ok(!book.some((line) => line.split(' ')[1] === '5'), `no claim keeps the stamp of a seat outside the census: ${book}`);
    await settles(s);
    paid(await w.fallback(1), payToOf(1), payToOf(2));
  } finally { await s.close(); }
});

test('a claim judged while the marker moves is judged by the new census, without a restart (kanban #6149)', async () => {
  const D = DISHONEST[0];
  let at = 100;
  const s = await seats(2, { markerOf: () => at, censusAt: (i, height, all) => [...all.map((x) => ({ node: x.hex, base: x.base })), ...(height === 100 ? [{ node: D.hex, base: null }] : [])] });
  try {
    const a = s.tickets.open('a'), stands = s.tickets.stands.bind(s.tickets);
    let moved = false;
    s.tickets.stands = async (json) => {
      if (!moved) {
        moved = true; at = 101;
        await fetch(`${s.all[0].base}/slash-seats?proof=${PROOF}`).then((r) => r.arrayBuffer());   // any ask judges the claims held by the new census: this one is not held yet
      }
      return stands(json);
    };
    const r = await s.post(0, a(payToOf(1), { by: D, atMs: T0 + 5 }));
    assert.deepEqual([moved, r.status, r.why], [true, 409, 'that stamp is not by a seat of the census of this slash']);
    assert.deepEqual(s.bookOf(0), []);
  } finally { await s.close(); }
});

test('the served-file payout is asked with the generation its holders sign with (kanban #6184)', async () => {
  const s = await seats(4);
  try {
    const w = holders(s, { generationAt: () => ({ epoch: 3, height: 1 }) }), a = s.tickets.open('a'), b = s.tickets.open('b');
    await w.read();
    await s.post(0, a(payToOf(1)));
    await s.quiet();
    paid(await w.fallback(0), payToOf(1));
    await s.post(0, b(payToOf(2)));
    await s.quiet();
    paid(await w.payout(0), payToOf(2));
    // other cases ask for payouts too: these runs' gathers are known by their signers
    const mine = gathersOf('served-file-payout').filter((g) => w.signers.includes(g.own));
    assert.ok(mine.length, 'the payout was asked for');
    for (const g of mine) handedOver(g, { epoch: 3, layout: s.all.map((y, j) => [y.hex, [j + 1]]), urlOf: (k) => `http://holder-${k}` });
  } finally { await s.close(); }
});
