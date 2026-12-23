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
import { serve } from '../src/server.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { encodeRoundContract, encodeEntryContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { contractFor } from './window-fixture.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { slashClaimDigest, slashClaimTimeDigest } from '../../arena-protocol/src/served-file.js';
import { pocketTicketId, pocketTicketToJson, pocketTicketFromJson, pocketTicketStands } from '../../arena-protocol/src/pocket.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => { const sk = taggedHash('ARENA/test/Claims6149', new TextEncoder().encode(String(n))); return { sk, hex: toHex(schnorr.getPublicKey(sk)), pub: schnorr.getPublicKey(sk) }; };
const SLASHED = key('slashed');
const DISHONEST = [key('dishonest-1'), key('dishonest-2')];
const PROOF_BYTES = Uint8Array.from([6, 1, 4, 9]);
const PROOF = toHex(taggedHash('ARENA/v1/SlashProof', PROOF_BYTES));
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
    open(name, amountMsat = 20_000_000n) {
      const player = key(`player-${name}`), id = toHex(taggedHash('ARENA/test/Ticket', new TextEncoder().encode(name)));
      tickets.set(id, { id, hoster: SLASHED.hex, round: 'cd'.repeat(32), player: player.hex, amountMsat, issuedMs: base - 7200e3, expiryMs: base + 3600e3 });
      /** A claim as a body: `payTo` signed by the player; `by` a seat key that stamps it `atMs`. */
      return (payTo, { by = null, atMs = 0, ...extra } = {}) => ({ slash: PROOF, ticket: { id }, sigs: [], payTo,
        sig: toHex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), player.sk)),
        ...(by ? { stamp: { seat: by.hex, atMs, sig: toHex(schnorr.sign(slashClaimTimeDigest({ slashId: PROOF, ticketId: id, atMs }), by.sk)) } } : {}), ...extra });
    },
  };
}

/**
 * `n` honest seats that are each other's census, with the two dishonest seats' keys in it (nothing answers at theirs). `cut(i, j)`: i cannot reach j.
 * `censusAt(i, height, all)` what seat i reads as the census at a height, `ruleFrom` the marker height the census rule starts at, `marker` the slash's.
 */
async function seats(n, { settleMs, censusAt, ruleFrom, marker, slash = { confirmed: T0 }, base = T0 } = {}) {
  const tickets = ticketBook(base), cuts = new Set(), all = [];
  for (let i = 0; i < n; i++) {
    const d = await serve(openStore(':memory:'), { port: 0, servedFileGiven: {
      claimSettleMs: settleMs, censusRuleFrom: ruleFrom,
      ...(censusAt && { censusAt: (height) => censusAt(i, height, all) }),
      peers: () => [...all.filter((_, j) => j !== i && !cuts.has(`${i}>${j}`)).map((s) => ({ node: s.hex, base: s.base })), ...DISHONEST.map((k) => ({ node: k.hex, base: 'http://127.0.0.1:1' }))],
      slashOf: (p) => (p === PROOF ? { id: PROOF, node: SLASHED.hex, offenceMs: slash.confirmed - 3600e3, slashMs: slash.confirmed, confirmedMs: slash.confirmed, escrowMsat: ESCROW_MSAT, ...(marker !== undefined && { markerHeight: marker }) } : null),
      ticketStands: (json) => tickets.stands(json) } });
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
  return { all, tickets, cuts, post, bookOf, listOf, quiet, agree, close };
}

const b32 = (n) => new Uint8Array(32).fill(n);
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
// THE CENSUS KEY: a polynomial of degree 2 under an even key, so 3 of the holders' 4 shares sign
const censusOf = () => {
  const seed = key('census').sk;
  let a0 = toScalar(seed);
  if (secp256k1.getPublicKey(seed, true)[0] === 3) a0 = N - a0;
  const co = [a0, toScalar(key('c1').sk), toScalar(key('c2').sk)];
  return { key: schnorr.getPublicKey(seed), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
};

/**
 * The slashed hoster's bond started on chain, and every seat of `s` a holder of the census key with the real release run over its own claims. A
 * holder asked for its share runs `check`, as on a seat. `asked[i]` what seat i answered each ask.
 */
function holders(s, { nowOf = () => Date.now, sends = (ask) => ask } = {}) {
  const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
  const census = censusOf(), censusHex = toHex(census.key);
  const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400;
  const hold = holdOutputKey({ ownerKey: SLASHED.pub, censusKey: census.key, panelA: [], panelB: [], bondMaturity: MATURITY, ...clocks }, { tweakPoint });
  const bond = { txid: b32(0x81), vout: 1 }, feeCoin = { txid: b32(0x82), value: 700n, script: fromHex(`5120${'83'.repeat(32)}`) };
  const startTx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(fromHex(PROOF), START_HEIGHT - 1, new TextEncoder().encode('arena'))] };
  const startRaw = serializeSpend({ ...startTx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(SLASHED.pub, census.key), new Uint8Array(65)], [new Uint8Array(64)]] });
  const startTxid = parseTransaction(startRaw).txid, startHex = toHex([...startTxid].reverse());
  const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: 700n, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });
  const chain = { tip: START_HEIGHT + clocks.fallbackBlocks - 1, utxo: new Map([[`${startHex}:0`, { at: START_HEIGHT, script: toHex(hold.script), sats: BOND }]]), sent: [] };
  const txOut = async (txid, vout) => { const u = chain.utxo.get(`${txid}:${vout}`); return u && u.at <= chain.tip ? { confirmations: chain.tip - u.at + 1, script: u.script, sats: u.sats } : null; };
  const send = async (hex) => {
    const tx = parseTransaction(fromHex(hex)), txid = toHex([...tx.txid].reverse());
    if (chain.sent.some((x) => x.txid === txid)) throw new Error('txn-already-known');
    const spends = tx.inputs.map((i) => `${toHex([...i.previousTxid].reverse())}:${i.previousVout}`);
    if (!spends.every((o) => chain.utxo.has(o))) throw new Error('bad-txns-inputs-missingorspent');
    spends.forEach((o) => chain.utxo.delete(o));
    tx.outputs.forEach((o, i) => chain.utxo.set(`${txid}:${i}`, { at: chain.tip, script: toHex(o.script), sats: o.value }));
    chain.sent.push({ txid, outputs: tx.outputs.map((o) => toHex(o.script)) });
    return txid;
  };
  const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: SLASHED.pub, bondMaturityHeight: MATURITY };
  const entries = [{ pubkey: SLASHED.pub, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'84'.repeat(32)}`), hold: { txid: toHex(startTxid), vout: 0, height: START_HEIGHT }, advert },
    ...s.all.map((x, i) => ({ pubkey: x.d.round.pubkey, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert }))];
  const runs = [], signers = [], dbs = [], asked = s.all.map(() => []), down = new Set();
  const urlOf = (k) => `http://holder-${k}`;
  const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchFn = async (url, init) => {
    const u = new URL(url), i = s.all.findIndex((x) => u.host === `holder-${x.hex}`);
    if (down.has(i)) throw new Error('connect ECONNREFUSED');
    if (u.pathname === '/slash-release') return answer(runs[i].served(u.searchParams.get('start')));
    if (u.pathname === '/census-sign/commit') { const said = await signers[i].takeCommit(sends(JSON.parse(init.body))); asked[i].push(said.ok ? 'signs' : said.why); return answer(said); }
    if (u.pathname === '/census-sign/share') return answer(await signers[i].takeShare(JSON.parse(init.body)));
    return { ok: false, status: 404, text: async () => 'no such door' };
  };
  s.all.forEach((x, i) => {
    const shares = { shares: new Map([[i + 1, census.share(i + 1)]]) };
    const hooks = x.d.servedFileHooks;
    runs.push(createSlashRelease({ key: x.d.round.pubkey, secret: x.d.round.identity.secret, networkId: NETWORK_ID_REGTEST, clocks, db: (dbs[i] = new DatabaseSync(':memory:')), tweakPoint,
      tipHeight: async () => chain.tip, entriesAtTip: async () => entries, rawTx: async (t) => (t === startHex ? startRaw : t === toHex([...feeCoin.txid].reverse()) ? feeFunding : null),
      unspent: async () => true, txOut, send, fetchProof: async () => PROOF_BYTES, judge: Object.assign(async () => ({ verdict: true, held: { offence: 'SERVED_FOREIGN_FILE' } }), { read: () => ({ ok: true, kind: 'served-file' }) }),
      panelsOf: () => ({ ok: false }), seatsOf: async () => [], federations: async () => [], urlOf, fetchFn, stepMs: 0,
      heldKey: (k) => (toHex(k) === censusHex ? shares : null), thresholdOf: (k) => (k === censusHex ? 3 : null), holdersOf: async () => s.all.map((y) => ({ key: y.hex, shares: 1 })),
      signer: () => signers[i], now: nowOf(i), chainTimeAt: async () => Date.now(), servedFilePayoutOf: hooks.payoutOf, servedFileClaims: hooks.claims }));
    signers.push(createCensusSigner({ key: x.d.round.pubkey, work: censusKeyWork, held: (k) => (toHex(k) === censusHex ? shares : null), rosterOf: () => ({ total: 4, threshold: 3 }),
      check: (request) => runs[i].checkOther(request) }));
  });
  /** Seat i files the fallback: the sent one, or null. */
  const fallback = async (i) => { const before = chain.sent.length; const done = await runs[i].pass(); return chain.sent.length > before ? chain.sent.at(-1) : (asked.refused = done, null); };
  /** Seat i asks for the next payout batch once the escrow's leaf has opened. */
  const payout = async (i) => { chain.tip += clocks.fallbackBlocks; const before = chain.sent.length; await runs[i].servedFile.pass(); return chain.sent.length > before ? chain.sent.at(-1) : null; };
  const clear = () => { for (const a of asked) a.length = 0; };
  /** Every holder reads the start before its fallback opens. */
  const read = async () => { const open = chain.tip; chain.tip = START_HEIGHT; for (const r of runs) await r.pass(); chain.tip = open; };
  return { chain, asked, down, read, fallback, payout, clear, entries, dbs };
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
      for (const i of [1, 2, 3]) assert.match(w.asked[i][0], /^this seat holds a claim your list leaves out or has worse \(ticket [0-9a-f]{16}\), passed on$/);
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
      await wait(300);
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

  test('a marker below the start height is judged as before: by the seats a seat knows now, a joined one takes claims', async () => {
    const s = await seats(4, { marker: MARKER, ruleFrom: MARKER + 1, censusAt: at([0, 1, 2]) });
    try {
      assert.equal((await s.post(3, s.tickets.open('a')(payToOf(1)))).status, 201);
      assert.equal((await s.agree('below the start')).length, 1);
      assert.deepEqual(await (await fetch(`${s.all[0].base}/slash-seats?proof=${PROOF}`)).json(), { ok: true, seats: [] });
    } finally { await s.close(); }
    const from = await seats(4, { marker: MARKER, ruleFrom: MARKER, censusAt: at([0, 1, 2]) });
    try {
      assert.equal((await from.post(3, from.tickets.open('a')(payToOf(1)))).why, why, 'at the start height the ruling holds');
      const named = await (await fetch(`${from.all[3].base}/slash-seats?proof=${PROOF}`)).json();
      assert.deepEqual(named.seats.map((x) => x.node).sort(), [...[0, 1, 2].map((i) => from.all[i].hex), ...DISHONEST.map((k) => k.hex)].sort(), 'the census, never the slashed node');
    } finally { await from.close(); }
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
  const WINDOW = 30 * 24 * 3600e3;
  /** Window open while the fallback pays `a` and `b` is claimed; then its end is `ago` ms past, by every clock. */
  async function ended(ago, nowOf) {
    const base = Date.now() - WINDOW, slash = { confirmed: base + 300e3 };
    const s = await seats(4, { slash, base, settleMs: 300 }), w = holders(s, { nowOf });
    // both claims stamped a quarter of an hour ago, so they stay inside the window when its end moves
    const before = { by: DISHONEST[0], atMs: Date.now() - 900e3 };
    await s.post(0, s.tickets.open('a')(payToOf(1), before));
    await s.quiet();
    paid(await w.fallback(0), payToOf(1));
    await s.post(0, s.tickets.open('b')(payToOf(2), before));
    await s.quiet();
    slash.confirmed = Date.now() - WINDOW - ago;
    w.clear();
    return { s, w };
  }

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

  test('a list reads each claimant\'s locked stake by its key: it comes off, and a round full of strangers\' entries does not hold the loop', async () => {
    const s = await seats(1);
    try {
      const db = s.all[0].d.round.db, rid = Buffer.alloc(32, 0xcd), round = realRound('locked');
      const columns = db.prepare('PRAGMA table_info(rounds)').all().filter((x) => x.notnull && x.dflt_value === null).map((x) => x.name);
      const names = [...new Set(['round_id', 'contract', 'opened_ms', ...columns])];
      db.prepare(`INSERT INTO rounds (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => ({ round_id: rid, contract: round.contract, opened_ms: T0 })[n] ?? 0));
      const insert = db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)');
      const enter = (n, player, stakeMsat) => insert.run(taggedHash('ARENA/test/Entry', new TextEncoder().encode(String(n))), rid, encodeEntryContract({ roundId: rid, playerPubkey: player, sessionPubkey: b32(4),
        stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, stakeCommitment: b32(5), vssSharesRef: b32(6), worldSecret: b32(9), stakePoint: new Uint8Array(33), feePreimage: b32(0),
        stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) }), T0);
      db.exec('BEGIN');
      for (let n = 0; n < 3000; n++) enter(n, key(`stranger-${n % 50}`).pub, 0n);
      enter('mine', key('player-mine').pub, 5_000_000n);
      db.exec('COMMIT');
      for (let n = 0; n < 200; n++) await s.post(0, s.tickets.open(`full-${n}`)(payToOf(n)));
      await s.post(0, s.tickets.open('mine')(payToOf('mine')));
      const t = performance.now(), list = s.all[0].d.servedFileHooks.payoutOf(PROOF, 100_000_000_000n, [], {}), ms = performance.now() - t;
      console.log(`6149 measured: the list of 201 claims on a round of 3,001 entries built in ${Math.round(ms)} ms`);
      assert.equal(list.due.find((d) => d.payTo === payToOf('mine')).msat, 15_000_000n);
      assert.ok(ms < 100, `${Math.round(ms)} ms`);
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
      await wait(400);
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
        let worst = 0, last = performance.now();
        const beat = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now; }, 5);
        const hooks = c.all[0].d.servedFileHooks;
        const request = list.claims.map((x) => ({ ...x }));
        const t0 = performance.now();
        const took = await hooks.claims.take(PROOF, request);
        const first = performance.now() - t0;
        await wait(20);   // the beat a hold delayed fires before it is stopped
        clearInterval(beat);
        console.log(`6149 measured: ${request.length} claims in a request, ${bytes} bytes; a holder that had none took ${took.asked.size} in ${Math.round(first)} ms, longest hold ${Math.round(worst)} ms (${took.why})`);
        const times = [];
        for (let i = 0; i < 3; i++) { const t = performance.now(); b.payoutOf(PROOF, ESCROW_MSAT, [], {}); times.push(Math.round(performance.now() - t)); }
        console.log(`6149 measured: the list of 1,500 claims built in ${times.join(', ')} ms`);
        assert.ok(worst < 100, `the loop was held ${Math.round(worst)} ms`);
        assert.ok(Math.min(...times) < 100, `a list takes ${times} ms`);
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
    await wait(1500);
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
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_heard WHERE round_id = ?').get(roundId(decodeRoundContract(s.contract))).n, 0, 'the heard row is gone');
    assert.deepEqual([2, 29, 60].map((d) => s.prune(d)), [true, true, true]);
    assert.equal(s.prune(63), false);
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
