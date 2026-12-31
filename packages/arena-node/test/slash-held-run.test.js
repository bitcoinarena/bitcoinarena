// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLOSING OF AN ESCROW THAT HOLDS A PART, SIGNED BY SEATS (kanban #6134; spec/tla/slash-close, the scenario of each test in its name). Real keys, real proofs, real BIP-341
// sighashes, a real FROST census key, and one chain with block times: it takes a lock time only once the median time has passed it (BIP-113). Each seat has its own store and
// reads the others at their doors. Nothing writes a version 2 table yet, so the tests put its spend on the chain and its bytes at the seats that signed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { arbitrationCommitment, holdReturnSpend, holdSlashSpend } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { OFF_TABLE_CLAIM, decodeSlashEscrowOutputs, encodeSlashEscrowOutputs, encodeSlashPayoutTable, escrowTableSpend, slashEscrowOutputsId, slashPayoutTableId } from '../../arena-protocol/src/slash.js';
import { closingPaid, escrowWitness, slashEscrowOutput, slashEscrowSpend } from '../../arena-protocol/src/slash-release.js';
import { NO_RUN, PROVEN_BY_FINALS, PROVEN_BY_LOCK_SET, decodeSlashEntryProof, encodeSlashEntryProof } from '../../arena-protocol/src/slash-entry-proof.js';
import { encodeEntryContract, entryId, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { runOf } from '../../arena-protocol/src/rerun.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodeLockSetCertificate, encodeLockSetCertificate, lockSetId, lockSetOf, lockSetSignatureId } from '../../arena-protocol/src/lock-set.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { compareBytes } from '../../arena-protocol/src/bytes.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { slashNeeds } from '../src/slash-keep.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { createServer as httpServer } from 'node:http';
import { roundRulesOf } from '../src/proof-judge.js';
import { packageOf } from '../src/plugin-package.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { releaseManifest } from '../../arena-protocol/src/game-registry.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { testGame, testHeadToHeadGame } from './plugins/sign.js';
import { CLOSING_STEP_BLOCKS, PROOF_IDS_READ, SLASH_CLOSE_SEC, entriesAsRead, entryProofsOf } from '../src/slash-held-run.js';

// every signature check that reaches libsecp256k1 (schnorr.js asks this module each time)
const secp = createRequire(new URL('../src/schnorr.js', import.meta.url))('tiny-secp256k1'), checkOnce = secp.verifySchnorr;
let checks = 0;
secp.verifySchnorr = (...a) => { checks += 1; return checkOnce(...a); };

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const tag = (n) => taggedHash('ARENA/test/HeldRun', Uint8Array.of(n));
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const THRESHOLD = 4;
/** The census key dealt over a polynomial of its own: a reshare deals the same key over another. */
const dealtOver = (...rest) => {
  let a0 = toScalar(tag(1));
  if (secp256k1.getPublicKey(tag(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, ...rest.map((n) => toScalar(tag(n)))];
  return { publicKey: schnorr.getPublicKey(tag(1)), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
};
const dealt = dealtOver(2, 3, 4);
const censusHex = toHex(dealt.publicKey);
const person = (n) => { const secret = tag(100 + n); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const b32 = (n) => new Uint8Array(32).fill(n);
const display = (internal) => toHex([...internal].reverse());
const range = (n) => Array.from({ length: n }, (_, i) => i);

const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const A = [1, 2, 3, 4].map(person), B = [5, 6, 7, 8].map(person), PANEL = [...A, ...B];
const panels = { panelA: A.map((p) => p.key), panelB: B.map((p) => p.key) };
const HOLDERS = [[person(50), [1, 2]], [person(51), [3, 4]], [person(52), [5]], [person(53), [6, 7]]];
/** The key's generations, each from the height of its record: seven shares, other holders, another threshold. */
const FIRST_DEAL = { epoch: 1, height: 0, holders: HOLDERS, threshold: THRESHOLD, share: dealt.share };
const RESHARED = { epoch: 2, holders: [[person(52), [1, 2]], [person(54), [3]], [person(55), [4, 5]], [person(56), [6, 7]]], threshold: 5, share: dealtOver(12, 13, 14, 15).share };
const RESHARED_AGAIN = { epoch: 3, holders: [[person(54), [1, 2]], [person(57), [3, 4]], [person(50), [5, 6, 7]]], threshold: 3, share: dealtOver(22, 23).share };
const START = 400, CLOSE = 420, BUILT = CLOSE + 6, T0 = 1_800_000_000, CLOSE_SEC = T0 + SLASH_CLOSE_SEC;
const BOND = 1_000_000n, ESCROW = 997_000n;
const fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const ROOMY = [fedA, fedB].map((federation) => ({ federation, status: 'OPEN', reserveKey: toHex(reserveKey(federation)), reserveSats: '100000', exposureCapSats: '9000000' }));
const NO_ROOM = ROOMY.map((f) => ({ ...f, exposureCapSats: '0' }));
const scriptOfAddress = (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`);

// ---- THE ROUND, ITS ENTRIES AND THEIR PROOFS ----
const committee = range(9).map((i) => person(20 + i));
const contract = {
  protocolVersion: 42, networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(1), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: fromHex(fedA), stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 300, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: committee.slice(0, 7).map((s) => s.key),
};
const ROUND = roundIdOf(contract), RID = toHex(ROUND);
const entryOf = (n) => ({ roundId: ROUND, playerPubkey: b32(0xa0 + n), sessionPubkey: b32(0x0b), stakeCommitment: b32(0x0c), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(n),
  vssSharesRef: new Uint8Array(32), stakePoint: fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), feePreimage: b32(0x20 + n), stakeLockOutpoint: { txid: b32(0x30 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x30 + n), outIdx: 1n }, claimKeyAttestationRef: new Uint8Array(32) });
const idOf = (n) => toHex(entryId(entryOf(n))), playerOf = (n) => toHex(b32(0xa0 + n));
const resultOf = (n, score = 900) => ({ roundId: ROUND, playerPubkey: b32(0xa0 + n), outcome: 'DELIVERED', score, transcriptHash: b32(0x44), simCoreHash: b32(1), nodePubkey: committee[0].key });
const finalsOf = (n, score = 900, by = committee.slice(0, 5)) => by.map((s) => signFinalSig({ roundId: ROUND, entryId: entryId(entryOf(n)), runId: runOf(resultOf(n, score)), signerPubkey: s.key, signedAtMs: windowsOf(contract).finalAfterMs + 1n }, (d) => schnorr.sign(d, s.secret)));
const proofs = new Map();
/** Five FINALs on entry `n`'s run of `score`. */
const proofOf = (n, score = 900) => { const k = `${n}:${score}`; if (!proofs.has(k)) proofs.set(k, encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry: encodeEntryContract(entryOf(n)), result: encodePlayerResult(resultOf(n, score)), finals: finalsOf(n, score) })); return proofs.get(k); };
const pid = (bytes) => toHex(decodeSlashEntryProof(bytes).id);
const setCertificate = (ns) => {
  const set = lockSetOf({ roundId: ROUND, entries: ns.map((n) => entryId(entryOf(n))) }), atMs = contract.entryCloseMs + 10n;
  return encodeLockSetCertificate({ set, sigs: committee.slice(0, 5).sort((a, b) => compareBytes(a.key, b.key)).map((s) => ({ key: s.key, atMs, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs }), s.secret) })) });
};

// ---- THE CHAIN ----
function chain(tip, timeOf) {
  const utxo = new Map(), mempool = [];
  const c = {
    tip, mempool, mined: [], timeOf,
    add(txid, vout, value, script, height) { utxo.set(`${txid}:${vout}`, { sats: value, script: toHex(script), height }); },
    txOut: async (txid, vout) => { const o = utxo.get(`${txid}:${vout}`); return o && o.height <= c.tip ? { sats: o.sats, script: o.script, confirmations: c.tip - o.height + 1 } : null; },
    send: async (hex) => {
      const tx = parseTransaction(fromHex(hex)), txid = display(tx.txid);
      if (mempool.some((m) => m.txid === txid)) throw new Error('txn-already-in-mempool');
      if (tx.locktime >= c.timeOf(c.tip) && tx.inputs.some((i) => i.sequence !== 0xffffffff)) throw new Error('non-final');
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
        m.took = m.spends.map((s) => [s, utxo.get(s)]); m.height = c.tip;
        for (const s of m.spends) utxo.delete(s);
        m.tx.outputs.forEach((o, i) => { if (o.script[0] !== 0x6a) utxo.set(`${m.txid}:${i}`, { sats: o.value, script: toHex(o.script), height: c.tip }); });
        c.mined.push(m);
      }
    },
    skip(to) { while (c.tip < to) c.mine(); },
    /** A reorg that leaves a transaction out: what it spent is unspent again. */
    undo(txid) { const [m] = c.mined.splice(c.mined.findIndex((x) => x.txid === txid), 1); for (const [s, o] of m.took) utxo.set(s, o); m.tx.outputs.forEach((_, i) => utxo.delete(`${txid}:${i}`)); return m; },
    rawTx: async (txid) => { const m = c.mined.find((x) => x.txid === txid); return m ? fromHex(m.hex) : null; },
    spenderOf: async (txid, vout, from, to) => { c.searched.push([from, to]); const m = [...c.mined, ...c.before].find((x) => x.spends.includes(`${txid}:${vout}`) && x.height >= from && x.height <= to); return m ? { txid: m.txid, height: m.height } : null; },
    searched: [],
    before: [],                                   // the spends of holds these tests put on the chain by their outputs alone, where one reads the block
    /** Long after: whoever was paid has moved it on, so nothing of that transaction is unspent. */
    moved(txid) { for (const name of [...utxo.keys()]) if (name.startsWith(`${txid}:`)) utxo.delete(name); },
  };
  return c;
}
/** 600 s a block, and 30 days gone by at block `close`. */
const timeWith = (close) => (h) => (h < close ? T0 + (h - START) * 600 : CLOSE_SEC + (h - close) * 600);

const escrowPanels = slashEscrowOutput({ ...panels, censusKey: dealt.publicKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
const escrowBare = slashEscrowOutput({ censusKey: dealt.publicKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
const LOSS = 101_000_000n;
/** A closing's fields where it pays nobody. */
const NO_ENTRY = { first: null, offence: b32(0), proofs: [], proven: [], missing: [], entries: [] };
/** What a bond of these tests was slashed for, where that does not matter: one false run. */
const ONE_OFFENCE = { offence: 'X', playerPubkey: b32(0xa9), contradictedRunId: 'c1'.repeat(32), replayed: { outcome: 'FAILED', score: 0 } };
const counted = (n, score = null, read = 'signatures') => ({ entryId: entryId(entryOf(n)), runId: score === null ? NO_RUN : runOf(resultOf(n, score)), read: score === null ? 'none' : read });
/** What each player of an entry with a run is owed; the entries read are kept in `asked`. */
const everyRunLoses = (asked = []) => async ({ entries, settled }) => {
  asked.push({ entries, settled });
  const of = entries.filter((e) => e.runId).map((e) => range(9).find((n) => idOf(n) === e.entryId));
  return { ok: true, losses: new Map(of.map((n) => [playerOf(n), LOSS])), entryIds: new Map(of.map((n) => [playerOf(n), entryId(entryOf(n))])) };
};

/** One bond of the round: its hold, and the table of `path` that spent it at `at` (none: the hold is unspent). `known: false`: no seat reads its fraud proof. */
function bondOf(n, { start = START, at = start + 2, over = {}, version = 2, spent = true, bare = false, known = true, held = ONE_OFFENCE } = {}) {
  const proofBytes = Uint8Array.of(5, 5, n), txid = b32(0x70 + n), hex = display(txid);
  const base = { networkId: NETWORK_ID_REGTEST, roundId: ROUND, proofId: taggedHash('ARENA/v1/SlashProof', proofBytes), bondTxid: b32(0x90 + n), bondVout: 1, entries: [], reserves: [], marginMsat: 0n, marginOff: 'reserves',
    outputs: [{ value: 700n, script: scriptOfAddress('filer'), pays: 'filer' }, { value: ESCROW, script: (bare ? escrowBare : escrowPanels).script, pays: 'escrow' }] };
  const table = version === 2 ? { ...base, version: 2, counted: [], unsure: [], proofs: [], settled: true, heldSats: ESCROW, holdAll: false, ...over } : { ...base, ...over };
  const bytes = encodeSlashPayoutTable(table), script = scriptOfAddress(`hold${n}`), path = bare ? 'fallback' : 'release';
  const spend = holdSlashSpend({ path, hold: { txid, vout: 0, value: BOND, script }, proofId: base.proofId, slashHeight: start - 1, table, tableId: slashPayoutTableId(table), clocks });
  return { n, start, at, spent, known, held, bare, path, hex, proofBytes, table, bytes, tableId: toHex(slashPayoutTableId(table)), script, spendTxid: display(parseTransaction(serializeSpend({ ...spend.tx, witnesses: [[new Uint8Array(64)]] })).txid), node: person(40 + n).hex };
}

/** The start of `b` as its filer sends it, at the 2 sat/vB of the rows below, and the fee coin it spends. */
function startOf(b) {
  const coin = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(0xb0 + b.n), vout: 0, sequence: 0 }], outputs: [{ value: 480n, script: scriptOfAddress(`fee${b.n}`) }], witnesses: [[new Uint8Array(64)]] }), { txid } = parseTransaction(coin);
  const raw = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b.table.bondTxid, vout: 1, sequence: 0xfffffffd }, { txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: b.script }, arbitrationCommitment(b.table.proofId, b.start - 1, new TextEncoder().encode('arena'))], witnesses: [[new Uint8Array(64), new Uint8Array(65), new Uint8Array(68), new Uint8Array(65)], [new Uint8Array(64)]] });
  return [[b.hex, raw], [display(txid), coin]];
}

function world({ bonds = [bondOf(1)], tip = 410, close = CLOSE, seats = PANEL, lossesOn = everyRunLoses(), federations = ROOMY, own = () => [], ports = true, holders = [], started = [], unreadAt = null, federationsAt = null, generations = null, of = contract, rules = null, ready = null } = {}) {
  const c = chain(tip, timeWith(close)), urlOf = (k) => `http://seat-${k}`, made = new Map(), dbs = new Map(), logs = [], asked = [];
  const onChain = (b) => (b.spent ? b.table.outputs.forEach((o, i) => c.add(b.spendTxid, i + 1, o.value, o.script, b.at)) : c.add(b.hex, 0, BOND, b.script, b.start));
  bonds.forEach(onChain);
  const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
  const live = { ports, oldest: 0 };              // `oldest`: the shares of the generations before this epoch are gone, as a seat drops them
  const gens = generations || [FIRST_DEAL], genAt = (h) => gens.filter((g) => g.height <= h).at(-1), keyReads = [];
  const sharesAt = (p, k, epoch = null) => {
    const g = toHex(k) === censusHex && gens.filter((x) => x.epoch >= live.oldest && (epoch === null || x.epoch === epoch) && x.holders.some(([h]) => h.hex === p.hex)).at(-1);
    return g ? { shares: new Map(g.holders.find(([h]) => h.hex === p.hex)[1].map((x) => [x, g.share(x)])), threshold: g.threshold } : null;
  };
  const doors = new Map();                        // seat -> what stands in for its answers
  const shelves = new Map(), joined = new Set();  // seat -> the fraud proofs in its store; the seats that read the starts they missed
  let asking = 0;
  const fetchFn = async (url, init) => { asking++; try { return await answerTo(url, init); } finally { asking--; } };
  /** What goes between the seats beside their passes has come to rest. */
  const quiet = async () => { for (let idle = 0; idle < 50; idle = asking ? 0 : idle + 1) await new Promise((r) => { setImmediate(r); }); };
  const answerTo = async (url, init = {}) => {
    const u = new URL(url), k = u.host.slice(5), s = made.get(k), body = init.body && JSON.parse(init.body);
    asked.push(`${init.method || 'GET'} ${u.pathname}`);
    if (doors.has(k)) { const said = await doors.get(k)(u, body, init.method || 'GET', init.signal); if (said !== undefined) return said === null ? answer({}, 404) : answer(said); }
    if (!s) return answer({}, 404);
    if (u.pathname === '/census-sign/commit') return answer(await s.signer.takeCommit(body));
    if (u.pathname === '/census-sign/share') return answer(await s.signer.takeShare(body));
    if (u.pathname === '/slash-release') return answer(s.run.served(u.searchParams.get('start')));
    if (u.pathname === '/slash-entry-proofs' && u.searchParams.has('entry')) return answer(s.run.entryBytesOf(u.searchParams.get('round'), u.searchParams.get('entry')));
    if (u.pathname === '/slash-entry-proofs' && init.method === 'POST') { const t = await s.run.takeEntryProof(u.searchParams.get('round'), fromHex(body.proof), { toAll: body.toAll }); return answer(t, t.ok ? 200 : t.status); }
    if (u.pathname === '/slash-entry-proofs') { const said = await s.run.entryProofsOf(u.searchParams.get('round'), u.searchParams.get('id')); return answer(said, said ? 200 : 404); }
    const carriers = /^\/slash\/([0-9a-f]{64})\/carriers$/.exec(u.pathname);
    if (carriers && init.method === 'POST') { const t = await s.run.takeCarrierPegIn(carriers[1], body); return answer(t, t.ok ? 200 : t.status); }
    return carriers ? answer(s.run.servedCarriers(carriers[1])) : answer({}, 404);
  };
  const everyHolder = [...new Map(gens.flatMap((g) => g.holders).map(([p]) => [p.hex, p])).values()];
  const census = [...PANEL, ...everyHolder].map((p, i) => ({ pubkey: p.key, txid: b32(10 + i), vout: 0, bondSats: String(5n * BOND), advert: {} })).concat(started);
  const byProof = new Map(bonds.map((b) => [toHex(b.table.proofId), b]));
  const rowsIn = (db, b) => db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate, hold_value, hold_script, slash_height) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2, ?, ?, ?)')
    .run(b.hex, b.start, b.known ? RID : null, toHex(b.table.proofId), b.node, `b${b.n}`, censusHex, Number(BOND), b.script, b.start - 1);
  const atSeat = (db, b) => {
    rowsIn(db, b);
    if (b.spent) db.prepare("INSERT INTO slash_spends (start, path, table_id, tbl, txid, fee, made_ms) VALUES (?, ?, ?, ?, ?, 0, 0)").run(b.hex, b.path, b.tableId, b.bytes, b.spendTxid);
  };
  /** A fraud proof as a seat has it: from its own store, else from another seat's, and then kept. */
  const proofAt = (p, id) => {
    const b = byProof.get(id);
    if (!b || !b.known || ![...shelves.values()].some((s) => s.has(id))) return null;
    shelves.get(p.hex).add(id);
    return b.proofBytes;
  };
  /** The hourly prune with the round's claim window long over: a fraud proof goes as soon as the seat's own rule lets it. */
  const prune = (p) => { const needs = slashNeeds(dbs.get(p.hex)), shelf = shelves.get(p.hex); for (const id of shelf) if (!needs.proof(fromHex(id))) shelf.delete(id); };
  /**
   * What a seat reads the starts it missed off: the starts in a range of its chain's blocks (`live.blind`: why its node does not hand them out), the started bonds of its census of a start's
   * block, the start itself, and the slashes the census at its tip shows still open: a hold spent no more than 31 days ago, or whose escrow is unspent (arena-protocol census-key-held.js).
   */
  const startsRead = { startsIn: async (from, to) => { if (live.blind) throw new Error(live.blind); return bonds.filter((b) => b.start >= from && b.start <= to).map((b) => ({ start: b.hex, height: b.start })); },
    rawTx: async (txid) => new Map(bonds.flatMap(startOf)).get(txid) ?? c.rawTx(txid),
    startedAt: async (h) => bonds.filter((b) => b.start === h).map((b) => ({ pubkey: fromHex(b.node), txid: b.table.bondTxid, vout: 1, bondSats: String(BOND), script: b.script, hold: { txid: toHex(fromHex(b.hex).reverse()), vout: 0, height: h }, advert: { censusKey: dealt.publicKey } })),
    spentAtTip: async () => { const open = []; for (const b of bonds) if (b.spent && b.at <= c.tip && (c.timeOf(c.tip) - c.timeOf(b.at) <= 31 * 86400 || await c.txOut(b.spendTxid, 2))) open.push({ start: b.hex, height: b.start }); return open; } };
  const start = (p) => {
    const db = dbs.get(p.hex) || new DatabaseSync(':memory:'), s = {};
    if (!shelves.has(p.hex)) shelves.set(p.hex, new Set(byProof.keys()));
    s.run = createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db, tweakPoint, tipHeight: async () => c.tip, entriesAtTip: async () => census, rawTx: c.rawTx, spenderOf: c.spenderOf,
      unspent: async (t, v) => !!(await c.txOut(t, v)), txOut: c.txOut, fetchProof: async (id) => proofAt(p, toHex(id)), ...(joined.has(p.hex) ? startsRead : {}),
      // it holds no seating certificate, as on day 30: it says what a proof held only of a slash that has started (kanban #7761)
      judge: Object.assign(async (bytes, { startHeight = null } = {}) => ({ verdict: startHeight === null ? undefined : true, held: byProof.get(toHex(taggedHash('ARENA/v1/SlashProof', bytes))).held }), { read: () => ({ ok: true, roundId: ROUND, contract: of }), ...(ready ? { ready } : {}) }), panelsOf: () => ({ ok: true, ...panels }), seatsOf: async () => [],
      lossesFor: async () => ({ ok: false, why: 'no table is built here' }), federations: async () => federations, federationsAt: async (h) => { if (h === unreadAt) throw new Error('the records of that height do not read'); return federationsAt ? federationsAt(h) : federations; }, chainTimeAt: async (h) => c.timeOf(h) * 1000,
      lossesOn, roundRules: rules || (() => ({ committee: committee.map((s2) => s2.key), headToHead: true })), ownProofs: async () => own(p),
      portFor: async (fid) => (live.ports ? { peginAddress: async () => `addr-${p.hex}-${fid}` } : null), scriptOf: scriptOfAddress, reserveKeyOf: async (fid) => reserveKey(fid), keepReserveRow: () => {}, urlOf,
      heldKey: (k, epoch) => sharesAt(p, k, epoch), thresholdOf: (k, h) => { keyReads.push(['threshold', h]); return (h === undefined ? gens.at(-1) : genAt(h)).threshold; },
      holdersOf: async (k, h) => { keyReads.push(['holders', h]); return holders.length ? genAt(h).holders.map(([x, xs]) => ({ key: x.hex, shares: xs.length })) : []; }, ...(generations ? { generationAt: (k, h) => genAt(h) } : {}), signer: () => s.signer, send: c.send, stepMs: 0, fetchFn, log: (x) => logs.push(x) });
    s.signer = createCensusSigner({ key: p.key, work: censusKeyWork, held: (k, epoch) => sharesAt(p, k, epoch), rosterOf: (k, h) => ({ total: 7, threshold: h.threshold }), check: (r) => s.run.checkOther(r) });
    if (!dbs.has(p.hex)) for (const b of bonds) atSeat(db, b);
    dbs.set(p.hex, db); made.set(p.hex, s);
  };
  const who = holders.length ? holders : seats;
  for (const p of who) start(p);
  const run = (p) => made.get(p.hex).run;
  const passAll = async (n = 1, list = who) => { let out = []; for (; n > 0; n--) out = (await Promise.all(list.map(async (p) => (await run(p).pass()).map((x) => ({ by: p.hex, ...x }))))).flat(); await quiet(); list.forEach(prune); return out; };
  const w = { c, live, run, passAll, quiet, start, doors, logs, asked, keyReads, db: (p) => dbs.get(p.hex), bonds, who,
    hand: async (p, bytes) => { const got = await run(p).takeEntryProof(RID, bytes); await quiet(); return got; },
    late: (p, n, at) => dbs.get(p.hex).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, pid(proofOf(n)), proofOf(n), at),
    has: async (p) => (await run(p).entryProofsOf(RID)).proofs.map((x) => x.id).sort(),
    kept: (p) => dbs.get(p.hex).prepare('SELECT id FROM slash_entry_proofs ORDER BY id').all().map((x) => x.id),
    count: (p, table) => dbs.get(p.hex).prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,
    /** That seat's store lost: every table empty but the start rows, which it reads off the chain again (slash-keeps-6134.test.js). */
    wipe: (p) => { dbs.set(p.hex, new DatabaseSync(':memory:')); shelves.set(p.hex, new Set()); start(p); for (const b of bonds) rowsIn(dbs.get(p.hex), b); },
    /** A seat with a new store in its place, which has everything still to read; of `knows` it has read the start already. */
    join: (p, knows = []) => { dbs.set(p.hex, new DatabaseSync(':memory:')); shelves.set(p.hex, new Set()); joined.add(p.hex); start(p); for (const b of knows) rowsIn(dbs.get(p.hex), b); },
    /** Whether that seat's own store has a bond's fraud proof. */
    hasFraudProof: (p, b) => shelves.get(p.hex).has(toHex(b.table.proofId)),
    /** A bond more of the round, slashed now. */
    slash: (b) => { onChain(b); byProof.set(toHex(b.table.proofId), b); for (const s of shelves.values()) s.add(toHex(b.table.proofId)); bonds.push(b); for (const db of dbs.values()) atSeat(db, b); },
    /** The escrow spends on the chain, read. */
    closings: () => c.mined.flatMap((m) => {
      const row = [...dbs.values()].map((db) => db.prepare('SELECT outputs, start FROM slash_escrow_props WHERE txid = ?').get(m.txid)).find(Boolean);
      if (!row) return [];
      const said = decodeSlashEscrowOutputs(new Uint8Array(row.outputs));
      // `owes` what a closing names for each player, `pays` what it pays them
      const byPlayer = (list) => Object.fromEntries(list.map((e) => [toHex(e.playerPubkey), e.lossMsat])), spends = [{ ...said, value: m.took[0][1].sats }];
      return [{ ...said, start: row.start, locktime: m.tx.locktime, owes: byPlayer(said.closing ? said.closing.entries : []), pays: byPlayer(said.closing ? closingPaid({ table: bonds.find((b) => b.hex === row.start).table, spends }) : []), named: said.closing && said.closing.proofs.map(toHex) }];
    }) };
  return w;
}
const waits = (said) => said.map((r) => r.why).filter(Boolean).join(' | ');
/** What a holder answers a closing of the first bond's escrow named by `proofs`: the reason, or undefined where it signs. */
const askHolder = async (w, p, ids, outputsId = '00'.repeat(32), b = w.bonds[0], loadHeight = BUILT) => (await w.run(p).checkOther({ kind: 'escrow', start: b.hex, tableId: b.tableId, escrow: `${b.spendTxid}:2`, loadHeight, outputsId, ...(ids ? { proofs: ids } : {}) }));

test('E5, E6: a proof one signer held at the close is in the closing; before the close + 6 nothing is signed, and the lock time is one second before the close', async () => {
  const w = world();
  assert.deepEqual(await w.hand(A[0], proofOf(1)), { ok: true, kept: true });
  for (const p of PANEL) w.doors.set(p.hex, (u, body, method) => (method === 'POST' && u.pathname === '/slash-entry-proofs' ? null : undefined));   // no other seat hears of it before the close
  w.c.skip(CLOSE - 1);
  await w.passAll();
  w.doors.clear();
  w.db(B[0]).exec('DELETE FROM slash_entry_proofs');
  for (let h = CLOSE; h < BUILT; h++) {
    w.c.skip(h);
    const said = await w.passAll();
    assert.equal(w.c.mempool.length, 0, `block ${h}`);
    assert.ok(PANEL.every((p) => !w.db(p).prepare('SELECT 1 FROM slash_escrow_props').get()), `no signature at block ${h}: ${waits(said)}`);
  }
  assert.deepEqual(w.kept(B[0]), [pid(proofOf(1))], 'read at A\'s door after the close');
  w.c.skip(BUILT);
  await w.passAll(2);
  w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.named, x.pays, x.closing.first, x.locktime], [[pid(proofOf(1))], { [playerOf(1)]: LOSS }, null, CLOSE_SEC - 1]);
  assert.deepEqual(new Set(x.outputs.map((o) => o.pays)), new Set(['player_carrier', 'reserves']), 'the player, and the rest to the reserves');
});

test('E6: a proof first shown from outside at the close + 3 is refused at every door, and no signer hands it on', async () => {
  const w = world();
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 3);
  const got = await w.hand(A[1], proofOf(2));
  assert.equal(got.status, 409); assert.match(got.why, /closed at block 420/);
  w.db(A[1]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, pid(proofOf(2)), proofOf(2), CLOSE + 3);
  assert.deepEqual(await w.has(A[1]), [pid(proofOf(1))], 'a proof A2 saw late is not served before the close + 6');
  await w.passAll();
  assert.deepEqual(await w.has(A[2]), [pid(proofOf(1))]);
});

test('a reorg that moves the start two blocks on moves the close two blocks, at a seat that has read the escrow long before', async () => {
  const w = world();
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  for (const p of PANEL) w.db(p).prepare('UPDATE slash_holds SET height = ?').run(START + 2);
  w.c.skip(BUILT + 1);
  assert.match(waits(await w.passAll(2)), new RegExp(`built from block ${BUILT + 2}`));
  assert.equal(w.c.mempool.length, 0);
  w.c.skip(BUILT + 2);
  await w.passAll(2);
  w.c.mine();
  assert.deepEqual(w.closings().map((x) => x.locktime), [CLOSE_SEC + 2 * 600 - 1]);
});

test('a round\'s certificate is checked once for all the entries it names, and proves none that it does not name (kanban #7698)', async () => {
  const w = world({ seats: [A[0]] }), certificate = setCertificate([1, 2]);
  const hand = async (n, cert = certificate) => { checks = 0; const got = await w.hand(A[0], encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry: encodeEntryContract(entryOf(n)), certificate: cert })); return [got.ok ? got.kept : got.why, checks]; };
  assert.deepEqual(await hand(1), [true, 5]);
  const { set, sigs } = decodeLockSetCertificate(certificate);     // the very signatures that were kept, each under its neighbour's key
  const swapped = encodeLockSetCertificate({ set, sigs: sigs.map((s, i) => ({ ...s, sig: sigs[(i + 1) % sigs.length].sig })) });
  assert.deepEqual(await hand(2, swapped), ['that certificate carries 0 good committee signatures, 5 needed', 5]);
  assert.deepEqual(await hand(2), [true, 0]);
  assert.deepEqual(await hand(3), ['the round\'s certificate does not name that entry', 0]);
  const forged = certificate.slice();
  forged[forged.length - 1] ^= 1;                 // the last byte of the last signature
  assert.deepEqual(await hand(3, forged), ['that certificate carries 4 good committee signatures, 5 needed', 1]);
});

test('E3: one valid proof more at one signer: all converge on it and the closing confirms', async () => {
  const w = world();
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 5);
  await w.passAll();
  w.db(B[3]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, pid(proofOf(2)), proofOf(2), CLOSE + 3);
  w.c.skip(BUILT);
  await w.passAll(1, PANEL.filter((p) => p !== B[3]).slice(0, 5));
  await w.passAll(1, [B[3]]);
  await w.passAll(2);
  assert.equal(w.c.mempool.length, 1, 'one closing');
  w.c.mine();
  const [x] = w.closings(), both = [pid(proofOf(1)), pid(proofOf(2))].sort();
  assert.ok(JSON.stringify(x.named) === JSON.stringify(both) || JSON.stringify(x.named) === JSON.stringify([both.find((i) => i === pid(proofOf(1)))]), 'every signed set holds the proof held in time');
  assert.deepEqual(PANEL.filter((p) => w.db(p).prepare('SELECT outputs FROM slash_escrow_props WHERE signature IS NOT NULL').all().some((r) => decodeSlashEscrowOutputs(new Uint8Array(r.outputs)).closing.proofs.length === 2)).length, 8, 'every signer signed the larger set');
});

test('E3: a signer that made three closings before it learnt what the others held in time: its largest set is read first, and all converge', async () => {
  const late = (w, n) => w.db(A[0]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, pid(proofOf(n)), proofOf(n), CLOSE + 9);
  const w = world(), others = PANEL.slice(1);
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.doors.set(A[0].hex, () => null);              // nobody reaches the first signer, nor it them, around the close
  w.db(A[1]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, 415, 0)').run(RID, pid(proofOf(4)), proofOf(4));
  w.c.skip(CLOSE + 5);
  await w.passAll(1, others);
  w.c.skip(BUILT);
  for (const p of others) w.doors.set(p.hex, () => null);
  for (const n of [0, 2, 3]) { if (n) late(w, n); await w.passAll(1, [A[0]]); }
  assert.equal(w.db(A[0]).prepare('SELECT COUNT(*) AS n FROM slash_escrow_props WHERE signature IS NOT NULL').get().n, 3);
  w.doors.clear();
  await w.passAll(4);
  const all = [1, 2, 3, 4].map((n) => pid(proofOf(n))).sort();
  const signed = PANEL.filter((p) => w.db(p).prepare('SELECT outputs FROM slash_escrow_props WHERE signature IS NOT NULL').all().some((r) => JSON.stringify(decodeSlashEscrowOutputs(new Uint8Array(r.outputs)).closing.proofs.map(toHex)) === JSON.stringify(all)));
  assert.equal(signed.length, 8, 'every signer signed the closing over all four');
  assert.equal(w.c.mempool.length, 1);
});

test('a member that serves forty closings of its own making has two of them read a pass, and the closing goes out beside them', async () => {
  const w = world(), b = w.bonds[0], bad = B[3];
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 5); await w.passAll();
  w.c.skip(BUILT);
  let lists = 0;
  const lie = range(40).map((i) => ({ escrow: `${b.spendTxid}:2`, path: 'release', outputsId: toHex(b32(i + 1)), loadHeight: BUILT, own: null, signatures: [],
    outputs: toHex(encodeSlashEscrowOutputs({ version: 2, tableId: fromHex(b.tableId), loadHeight: BUILT, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 1n, script: scriptOfAddress('x'), pays: 'reserves' }], closing: { ...NO_ENTRY, proofs: [b32(i + 1), decodeSlashEntryProof(proofOf(1)).id] } })) }));
  w.doors.set(bad.hex, (u) => { if (u.pathname === '/slash-entry-proofs') { lists++; return { closed: true, proofs: [] }; } return u.pathname === '/slash-release' ? { escrow: { proposals: lie } } : undefined; });
  const reads = () => w.asked.filter((x) => x === 'GET /slash-entry-proofs').length, had = reads();
  await w.passAll(1, [A[1]]);
  assert.deepEqual([lists, reads() - had], [2, 2], 'two of the forty were tried, and no other seat asked for their proofs');
  await w.passAll(2, PANEL.filter((p) => p !== bad));
  assert.equal(w.c.mempool.length, 1);
});

test('E4: a second closing without a proof of the first gets no signature, also after a restart; nor does one without a proof held in time', async () => {
  const [h0, h1] = HOLDERS.map(([p]) => p), w = world({ bonds: [bondOf(1, { bare: true })], holders: HOLDERS.map(([p]) => p) });
  await w.hand(h0, proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 5); await w.passAll();
  w.c.skip(BUILT + 1);
  const p1 = pid(proofOf(1)), p2 = pid(proofOf(2));
  assert.match((await askHolder(w, h1, [])).why, /lacks the proof .* held in time/);
  w.db(h0).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, p2, proofOf(2), CLOSE + 9);
  const idFrom = (r) => r.why.match(/own outputs at \d+ are ([0-9a-f]{16})/)[1];
  assert.ok(idFrom(await askHolder(w, h1, [p1])), 'nothing signed yet: a closing over the first proof alone is built');
  // h0 PROPOSES BOTH: h1 learns the second from it and signs
  const both = [p1, p2].sort();
  await w.run(h0).pass();
  const row = w.db(h1).prepare('SELECT outputs, outputs_id FROM slash_escrow_props WHERE given = 1').get();
  assert.deepEqual(decodeSlashEscrowOutputs(new Uint8Array(row.outputs)).closing.proofs.map(toHex), both, 'h1 signed the closing over both');
  w.c.mempool.length = 0;
  assert.match((await askHolder(w, h1, [p1])).why, new RegExp(`lacks the proof ${p2.slice(0, 16)}`));
  w.start(h1);
  assert.match((await askHolder(w, h1, [p1])).why, new RegExp(`lacks the proof ${p2.slice(0, 16)}`), 'after a restart too');
  assert.equal((await askHolder(w, h1, both, row.outputs_id, w.bonds[0], decodeSlashEscrowOutputs(new Uint8Array(row.outputs)).loadHeight)).ok, true, 'the same closing again is signed');
});

test('a stranger\'s asks at a holder\'s door that name made-up proofs cost each signer\'s list once a block, and a list that is none is refused by name', async () => {
  const w = world({ bonds: [bondOf(1, { bare: true })], holders: HOLDERS.map(([p]) => p) }), h = HOLDERS[1][0];
  await w.hand(h, proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 5); await w.passAll();
  w.c.skip(BUILT + 1);
  const reads = () => w.asked.filter((x) => x === 'GET /slash-entry-proofs').length, had = reads(), p1 = pid(proofOf(1));
  for (let i = 1; i <= 6; i++) assert.match((await askHolder(w, h, [toHex(b32(i)), p1])).why, /the proof .* cannot be read here/);
  assert.equal(reads() - had, 3, 'the three other holders, once');
  for (const bad of [[p1, p1], ['ff'.repeat(32), p1], ['zz'], [7], [null]]) assert.match((await askHolder(w, h, bad)).why, /names its proofs in order, each once/);
  assert.match((await askHolder(w, h, [p1])).why, /own outputs/);
});

test('the census key\'s leaf closes an escrow with no panels: the request names the proofs, each holder builds the bytes itself', async () => {
  const atDoor = [], reader = everyRunLoses(), holders = HOLDERS.map(([p]) => p), w = world({ bonds: [bondOf(1, { bare: true })], holders, lossesOn: (x) => { atDoor.push(x.atDoor); return reader(x); } });
  await w.hand(holders[2], proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE + 5); await w.passAll();
  w.c.skip(BUILT + 7);
  assert.match((await askHolder(w, holders[1], [pid(proofOf(1))], undefined, undefined, BUILT + 6)).why, new RegExp(`names height ${BUILT}, not ${BUILT + 6}`));
  // kanban #7530: the losses are read as asked at the door for a holder that is asked, and as its own for the pass that builds the closing
  assert.match((await askHolder(w, holders[1], [pid(proofOf(1))])).why, /this seat's own outputs at/);
  assert.deepEqual(atDoor, [true]);
  await w.run(holders[0]).pass();
  assert.deepEqual(atDoor.slice(0, 2), [true, false]);
  await w.passAll(2);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.named, x.pays, x.locktime, x.loadHeight], [[pid(proofOf(1))], { [playerOf(1)]: LOSS }, CLOSE_SEC - 1, BUILT]);
});

/** The bond's escrow under the census key alone, the key dealt again at each of `heights`, and a proof at one of its newest holders. */
async function reshared(heights) {
  const generations = [FIRST_DEAL, ...[RESHARED, RESHARED_AGAIN].slice(0, heights.length).map((g, i) => ({ ...g, height: heights[i] }))];
  const holders = [...new Map(generations.flatMap((g) => g.holders).map(([p]) => [p.hex, p])).values()], w = world({ bonds: [bondOf(1, { bare: true })], holders, generations });
  await w.passAll();
  assert.equal((await w.hand(generations.at(-1).holders[1][0], proofOf(1))).ok, true);
  w.c.skip(CLOSE + 5); await w.passAll(2);
  return { w, generations, newest: generations.at(-1), sentBy: async () => (await w.passAll(2)).find((r) => r.ok && r.path === 'escrow-fallback') };
}
const keysOf = (g) => g.holders.map(([p]) => p.hex);

test('day 30 after one reshare and after two: the closing goes out under the same key, by the holders and the threshold that stand at the height it names', async () => {
  for (const heights of [[410], [410, 418]]) {
    const { w, newest, sentBy } = await reshared(heights);
    w.live.oldest = newest.epoch;                 // the replaced shares are long gone
    w.c.skip(BUILT);
    const sent = await sentBy();
    assert.ok(sent, `${heights.length} reshare(s): sent`);
    assert.ok(sent.signers.every((k) => keysOf(newest).includes(k)), 'only holders of the newest generation signed');
    w.c.mine();
    const [x] = w.closings();
    assert.deepEqual([x.loadHeight, x.named, x.pays], [BUILT, [pid(proofOf(1))], { [playerOf(1)]: LOSS }]);
  }
});

test('a key dealt again after the height a closing names: the holders at that height sign with the shares of that time, and once those are gone the next week\'s closing goes to the new ones', async () => {
  const before = await reshared([BUILT + 3]);
  before.w.c.skip(BUILT + 10);
  const sent = await before.sentBy();
  assert.equal(sent.loadHeight, BUILT);
  assert.ok(sent.signers.every((k) => keysOf(FIRST_DEAL).includes(k)), 'nobody mixes the shares of two generations');

  const after = await reshared([BUILT + 3]);
  after.w.live.oldest = 2;
  after.w.c.skip(BUILT + CLOSING_STEP_BLOCKS - 1);
  assert.equal(await after.sentBy(), undefined, 'the shares of the height it names are gone everywhere');
  after.w.c.skip(BUILT + CLOSING_STEP_BLOCKS);
  const next = await after.sentBy();
  assert.equal(next.loadHeight, BUILT + CLOSING_STEP_BLOCKS);
  assert.ok(next.signers.every((k) => keysOf(RESHARED).includes(k)));
});

test('an escrow of version 1 reads its holders at the start and the newest threshold, however often the key was dealt again', async () => {
  const entry = { entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }, generations = [FIRST_DEAL, { ...RESHARED, height: 410 }];
  const w = world({ bonds: [bondOf(1, { bare: true, version: 1, over: { entries: [entry] } })], holders: HOLDERS.map(([p]) => p), generations, tip: 440 });
  await w.passAll(2);
  const of = (what) => [...new Set(w.keyReads.filter(([x]) => x === what).map(([, h]) => h))];
  // holders at the start: who is asked and whose turn it is; at 410, the newest dealing: the generation they sign with (kanban #6184)
  assert.deepEqual([of('holders'), of('threshold')], [[START, 410], [undefined]]);
});

/** To the first block a closing of the first bond may be built at, a pass at each block of the window. */
const toBuilt = async (w, close = CLOSE, list = undefined) => { for (let h = close; h <= close + 6; h++) { w.c.skip(h); await w.passAll(1, list); } };

test('a panel member that serves junk at every door stops nobody: the closing goes out beside it', async () => {
  const bad = B[3], honest = PANEL.filter((p) => p !== bad), p1 = pid(proofOf(1)), unknown = toHex(b32(0xee));
  const closingOver = (b, ids) => toHex(encodeSlashEscrowOutputs({ version: 2, tableId: fromHex(b.tableId), loadHeight: BUILT - 2, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 1n, script: scriptOfAddress('x'), pays: 'reserves' }], closing: { ...NO_ENTRY, proofs: ids.map(fromHex) } }));
  const lists = { empty: { round: RID, closed: true, proofs: [] }, null: null, holes: { proofs: [null] }, number: { proofs: 5 }, 'an id that is none': { proofs: [{ id: 7, inTime: true }, { id: unknown, inTime: true }] } };
  await Promise.all(Object.entries(lists).map(async ([name, list]) => {
    const w = world(), b = w.bonds[0], like = { escrow: `${b.spendTxid}:2`, path: 'release', outputsId: unknown, loadHeight: BUILT - 2, outputs: closingOver(b, [p1, unknown].sort()) };
    let read = 0;
    w.doors.set(bad.hex, (u, body, method) => {
      if (u.pathname === '/slash-entry-proofs' && method === 'GET') { read++; return u.searchParams.has('id') ? { id: unknown, bytes: 5, inTime: true } : list ?? {}; }
      if (u.pathname.endsWith('/carriers')) return { carriers: 5 };
      return u.pathname === '/slash-release' ? { release: { table: 'zz' }, escrow: { proposals: [null, 7, { ...like, outputs: 'zz' }, { ...like, signatures: 5 }, { ...like, outputsId: toHex(b32(0xed)), own: { node: A[0].hex, signature: null }, signatures: [null, { node: 5 }] }] } } : undefined;
    });
    await w.hand(A[0], proofOf(1));
    await w.passAll(1, honest);
    await toBuilt(w, CLOSE, honest);
    await w.passAll(1, honest);
    assert.ok(read > 1, `${name}: its list was read`);
    assert.equal(w.c.mempool.length, 1, `${name}: closed`);
  }));
});

test('one proposal that throws ends no pass, and a real signature beside junk counts', async () => {
  const w = world({ unreadAt: BUILT - 2 }), b = w.bonds[0], bad = B[3], up = [A[0], A[1], A[2], B[0], B[1], bad];   // t of panel B needs the one that serves junk too
  const unread = toHex(encodeSlashEscrowOutputs({ version: 1, tableId: fromHex(b.tableId), loadHeight: BUILT - 2, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 1n, script: scriptOfAddress('x'), pays: 'reserves' }] }));
  w.doors.set(bad.hex, (u) => {
    if (u.pathname !== '/slash-release') return undefined;
    const said = w.run(bad).served(u.searchParams.get('start'));
    if (said.escrow) said.escrow.proposals = [null, { escrow: `${b.spendTxid}:2`, path: 'release', outputs: 'zz', loadHeight: 1 }, { escrow: `${b.spendTxid}:2`, path: 'release', outputsId: 'ab'.repeat(32), loadHeight: BUILT - 2, outputs: unread }, ...said.escrow.proposals.map((p) => ({ ...p, signatures: [null, { node: A[3].hex, signature: 7 }, ...p.signatures] }))];
    return said;
  });
  await w.hand(A[0], proofOf(1));
  await w.passAll(1, up);
  await toBuilt(w, CLOSE, up);
  await w.passAll(1, up);
  assert.equal(w.c.mempool.length, 1);
  assert.ok(w.logs.some((l) => /is left out: the records of that height do not read/.test(l)));
});

test('a seat that lacks the confirmed table takes it from the next peer when the first serves none that reads', async () => {
  const w = world(), late = A[1];
  w.db(late).exec('DELETE FROM slash_spends');
  let asked = 0;
  w.doors.set(A[0].hex, (u) => { if (u.pathname !== '/slash-release') return undefined; asked++; return { release: { table: 'zz' }, fallback: { table: 7 } }; });
  await w.passAll(1, [late]);
  assert.ok(asked > 0 && w.db(late).prepare('SELECT 1 FROM slash_confirmed').get());
});

test('a door that lists a thousand proofs and shows none is left after the first eight', async () => {
  const w = world(), bad = B[3], asks = [];
  await w.passAll(1, [A[1]]);
  w.doors.set(bad.hex, (u) => { if (u.pathname !== '/slash-entry-proofs') return undefined; asks.push(u.search); return u.searchParams.has('id') ? { bytes: 'ff' } : { closed: true, proofs: range(1000).map((i) => ({ id: `${i}`.padStart(64, '0'), inTime: true })) }; });
  w.c.skip(CLOSE + 1);
  await w.passAll(1, [A[1]]);
  assert.equal(asks.length, 1 + 8);
});

test('E5: a proof another signer held at the close, taken in the 6 blocks after it, was held in time here too: no closing without it is signed', async () => {
  const holders = HOLDERS.map(([p]) => p), w = world({ bonds: [bondOf(1, { bare: true })], holders });
  await w.passAll();
  w.c.skip(CLOSE - 1);
  w.late(holders[0], 1, CLOSE - 1);
  w.c.skip(CLOSE + 1); await w.passAll();
  assert.deepEqual(w.kept(holders[1]), [pid(proofOf(1))]);
  w.c.skip(BUILT + 1);
  assert.match((await askHolder(w, holders[1], [])).why, /lacks the proof .* held in time/);
});

test('E4: from the close + 4 a dishonest signer shows one proof to two signers and another to a third: what it handed over is handed on by nobody, and all sign one closing', async () => {
  const bad = B[3], honest = PANEL.filter((p) => p !== bad), w = world(), shows = new Map([[A[1].hex, 2], [B[1].hex, 2], [B[0].hex, 3]]), [p1, p2, p3] = [1, 2, 3].map((n) => pid(proofOf(n)));
  let to = null;
  w.doors.set(bad.hex, (u, body, method) => {
    if (u.pathname !== '/slash-entry-proofs' || method !== 'GET' || !to) return null;
    const n = shows.get(to), id = u.searchParams.get('id');
    return id ? { id, bytes: toHex(proofOf(n)), inTime: true } : { round: RID, closed: true, proofs: n ? [{ id: pid(proofOf(n)), inTime: true }] : [] };
  });
  await w.hand(A[0], proofOf(1));
  await w.passAll(1, honest);
  for (let h = CLOSE; h < CLOSE + 4; h++) { w.c.skip(h); await w.passAll(1, honest); }
  w.c.skip(CLOSE + 5);
  for (const p of honest) { to = p.hex; await w.passAll(1, [p]); }
  assert.deepEqual([w.kept(A[1]), w.kept(B[0])], [[p1, p2].sort(), [p1, p3].sort()]);
  assert.deepEqual([await w.has(A[1]), await w.has(B[0])], [[p1], [p1]], 'in the window a door shows only what its seat held at the close itself');
  await w.passAll(1, honest);
  assert.deepEqual([w.kept(A[0]), w.kept(A[2])], [[p1], [p1]]);
  w.c.skip(BUILT);
  await w.passAll(3, honest);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.named, x.pays], [[p1, p2, p3].sort(), Object.fromEntries([1, 2, 3].map((n) => [playerOf(n), LOSS]))]);
  assert.deepEqual((await w.run(A[1]).entryProofsOf(RID)).proofs.find((p) => p.id === p2).inTime, false, 'shown after the close + 6, and not as held at the close');
});

test('a started bond in the census blocks a closing only where this seat has not read it, and then until its return + 6', async () => {
  const hold = b32(0x3a); hold[0] = 0x3b;         // not the same read backwards
  const started = [{ pubkey: person(60).key, txid: b32(0x3c), vout: 0, bondSats: String(BOND), advert: {}, hold: { txid: toHex(hold), vout: 0, height: START + 5 } }];
  for (const read of [true, false]) {
    const w = world({ started });
    if (read) for (const p of PANEL) w.db(p).prepare("INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms) VALUES (?, ?, ?, ?, ?, 'x:0', 0)").run(display(hold), START + 5, '77'.repeat(32), '78'.repeat(32), person(60).hex);
    await w.hand(A[0], proofOf(1));
    await w.passAll();
    await toBuilt(w);
    const said = await w.passAll();
    assert.equal(w.c.mempool.length, read ? 1 : 0, read ? 'a bond of another round, read, blocks nothing' : 'unread');
    if (read) continue;
    assert.match(waits(said), /a started bond this seat has not read/);
    w.c.skip(START + 5 + 36 + 6); await w.passAll(2);
    assert.equal(w.c.mempool.length, 1);
  }
});

// ---- UNTIL WHEN A SEAT KEEPS A ROUND'S RECORDS (slash-keep.js) ----
test('the entry proofs stay until the round\'s closing is 6 blocks deep, the start row until 31 days after its hold was spent; the table and the closing stay', async () => {
  const w = world(), [b] = w.bonds;
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  await toBuilt(w);
  await w.passAll(2);
  w.c.mine();
  const closed = w.c.tip, at = async (h) => { w.c.skip(h); await w.passAll(); return PANEL.map((p) => `${w.count(p, 'slash_entry_proofs')} ${w.count(p, 'slash_holds')} ${w.count(p, 'slash_ended')}`); };
  const all = (x) => PANEL.map(() => x);
  assert.deepEqual(await at(closed + 4), all('1 1 0'), '5 deep');
  assert.deepEqual(await at(closed + 5), all('0 1 0'), '6 deep');
  assert.deepEqual(PANEL.map((p) => w.count(p, 'slash_entry_bytes')), PANEL.map(() => 1), 'the contract and the result it carried stay');
  const spentSec = w.c.timeOf(b.at); let last = closed;
  while (w.c.timeOf(last + 1) - spentSec <= 31 * 86400) last++;
  assert.deepEqual(await at(last), all('0 1 0'), '31 days');
  assert.deepEqual(await at(last + 1), all('0 0 1'), 'and one block more');
  for (const p of PANEL) {
    assert.deepEqual([w.count(p, 'slash_confirmed'), w.count(p, 'slash_tables'), w.count(p, 'slash_escrow_chain')], [1, 1, 1]);
    const said = w.run(p).served(b.hex);
    assert.deepEqual([said.confirmed.table, said.escrow.spends.length], [toHex(b.bytes), 1], 'still read at its door');
  }
  w.start(A[0]); await at(last + 2);
  assert.equal(w.count(A[0], 'slash_holds'), 0, 'and not read again after a restart');
});

/** The first bond's row gone, 31 days after its hold was spent; then a second bond of the round slashed, and the first block its closing may be built at. */
async function slashedLate(w, { held = undefined, before = () => {} } = {}) {
  let over = w.c.tip; while (w.c.timeOf(over) - w.c.timeOf(w.bonds[0].at) <= 31 * 86400) over++;
  w.c.skip(over); await w.passAll();
  assert.deepEqual([w.count(A[0], 'slash_holds'), w.count(A[0], 'slash_ended')], [0, 1]);
  const kept = w.count(A[0], 'slash_entry_proofs'), late = bondOf(2, { start: over + 1, ...(held ? { held } : {}) });
  before();
  return { kept, late, said: await slashedTo(w, late) };
}
/** `bond` slashed on the chain, and the first block its closing may be built at. */
async function slashedTo(w, bond) {
  w.c.skip(bond.at); w.slash(bond); w.c.skip(bond.at + 6); await w.passAll();
  let close = bond.start; while (w.c.timeOf(close) - w.c.timeOf(bond.start) < SLASH_CLOSE_SEC) close++;
  await toBuilt(w, close);
  return w.passAll();
}
/** The first bond's closing on the chain, 6 blocks deep. */
async function firstClosed(w) {
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  await toBuilt(w);
  await w.passAll(2);
  w.c.mine(); w.c.skip(w.c.tip + 6); await w.passAll();
}

test('a bond slashed after the round\'s last escrow closed takes its entries from the first closing and closes, with no proof left at any seat', async () => {
  const asked = [], w = world({ lossesOn: everyRunLoses(asked) });
  await firstClosed(w);
  const read = asked.length, { kept, late } = await slashedLate(w);
  assert.equal(kept, 0);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const [x, y] = w.closings();
  assert.deepEqual([x.pays, y.start, y.pays, y.named, toHex(y.closing.first)], [{ [playerOf(1)]: LOSS }, late.hex, {}, [], toHex(slashEscrowOutputsId(x))]);
  assert.ok(y.outputs.length > 0 && y.outputs.every((o) => o.pays === 'reserves'), 'the loss was paid once, so all of the second bond goes to the reserves');
  assert.equal(asked.length, read, 'no loss is read again');
});

// ---- A SEAT WHOSE STORE IS NEW AFTER THE ROUND'S FIRST BOND HAS ENDED ----
/**
 * `bond` over at every seat and all it paid moved on, a second one slashed since, for `held`; then a signer of panel B with a new store, which `knows` of the second start alone or of none. One
 * more signer of each panel is away, so nothing goes out without the new one. `proofs` are handed in before the round's first closing.
 */
async function newSeatLate({ bond = bondOf(1), held = undefined, lossesOn = everyRunLoses(), proofs = [1], knows = false } = {}) {
  const w = world({ bonds: [bond], lossesOn }), closes = !!bond.table.version, fresh = B[2], up = [...A.slice(0, 3), B[0], B[1], fresh], hand = async () => { for (const n of proofs) await w.hand(A[0], proofOf(n)); };
  if (closes) { await hand(); await firstClosed(w); }
  let over = w.c.tip; while (w.c.timeOf(over) - w.c.timeOf(bond.at) <= 31 * 86400) over++;
  w.c.skip(over); await w.passAll();
  w.c.before.push({ txid: bond.spendTxid, height: bond.at, spends: [`${bond.hex}:0`] });
  for (const txid of [bond.spendTxid, ...w.c.mined.map((m) => m.txid)]) w.c.moved(txid);
  const late = bondOf(2, { start: over + 1, ...(held ? { held } : {}) });
  w.c.skip(late.at); w.slash(late); w.c.skip(late.at + 6); await w.passAll();
  if (!closes) await hand();
  for (const p of [A[3], B[3]]) w.doors.set(p.hex, () => null);
  w.join(fresh, knows ? [late] : []);
  let close = late.start; while (w.c.timeOf(close) - w.c.timeOf(late.start) < SLASH_CLOSE_SEC) close++;
  return { w, bond, late, fresh, up, close };
}
/** What that seat has signed of a bond's escrow, by txid. */
const signedAt = (w, p, b) => w.db(p).prepare('SELECT txid FROM slash_escrow_props WHERE start = ? AND signature IS NOT NULL').all(b.hex).map((r) => r.txid);

test('a seat with a new store reads a round whose first bond has ended as the old seats do, and the late bond\'s closing goes out with its signature', async () => {
  const paid = bondOf(1, { version: 1, over: { entries: [{ entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }], outputs: [{ value: ESCROW, script: scriptOfAddress('carrier'), pays: 'player_carrier' }] } });
  const cases = { 'the same offence': [{}, {}], 'another offence': [{ bond: bondOf(1, { held: cheated(3, { 1: 500_000_000n }) }), held: cheated(4, { 2: LOSS }), lossesOn: costsOf(), proofs: [2] }, { [playerOf(2)]: LOSS }],
    'a version 1 table, whose fraud proof is gone everywhere': [{ bond: paid }, {}] };
  for (const [name, [how, pays]] of Object.entries(cases)) {
    const { w, bond, late, fresh, up, close } = await newSeatLate(how);
    assert.equal(w.hasFraudProof(A[0], bond), !!bond.table.version, `${name}: what a seat still has of the first bond`);
    assert.equal(w.count(fresh, 'slash_holds'), 0);
    await toBuilt(w, close, up);
    const said = await w.passAll(2, up);
    assert.equal(w.db(fresh).prepare('SELECT rate FROM slash_holds WHERE start = ?').get(late.hex).rate, 2, 'its start, read off the chain, is the one the others have');
    assert.equal(w.c.mempool.length, 1, `${name}: ${waits(said.filter((r) => r.by === fresh.hex))}`);
    for (const p of [fresh, A[0]]) assert.ok(signedAt(w, p, late).includes(w.c.mempool[0].txid), `${name}: the same bytes`);
    w.c.mine();
    const y = w.closings().find((x) => x.start === late.hex);
    assert.deepEqual([y.pays, y.closing.first === null], [pays, !bond.table.version], name);
  }
});

test('a seat with a new store signs nothing for a late bond while its own chain does not show it the starts before, and asks no peer which there were', async () => {
  const { w, late, fresh, up, close } = await newSeatLate({ knows: true });
  w.live.blind = 'Block not available (pruned data)';
  await toBuilt(w, close, up);
  for (let i = 0; i < 13; i++) {
    w.c.mine();
    assert.match(waits((await w.passAll(1, up)).filter((r) => r.by === fresh.hex)), /this seat (has not read|cannot read) its own chain for the slash starts of blocks 300 to \d+/);
  }
  assert.deepEqual([signedAt(w, fresh, late), w.c.mempool.length], [[], 0]);
  assert.equal(w.logs.filter((l) => /cannot read the blocks \d+ to \d+ of its own chain for slash starts \(Block not available/.test(l)).length, 2, 'said once in the log for the older blocks, and once for the newer ones');
  assert.match(w.run(fresh).served(late.hex).waits.join(' '), /This seat signs no closing of that round: this seat cannot read its own chain for the slash starts .*pruned data/);
  assert.ok(!w.asked.includes('GET /slash-releases'));
  w.live.blind = null;
  await overBlocks(w, 9, up);
  assert.equal(w.c.mempool.length, 1);
  assert.ok(signedAt(w, fresh, late).includes(w.c.mempool[0].txid));
});

test('a slash of today, with a version 1 table, keeps its row for good as on 2.0: the list and a carrier that pays later still find it; its fraud proof goes', async () => {
  const b = bondOf(1, { version: 1, over: { outputs: [{ value: ESCROW, script: scriptOfAddress('done'), pays: 'reserves' }] } }), w = world({ bonds: [b] });
  let over = w.c.tip; while (w.c.timeOf(over) - w.c.timeOf(b.at) <= 31 * 86400) over++;
  w.c.skip(over - 1); await w.passAll();
  assert.equal(w.hasFraudProof(A[0], b), true);
  for (const h of [over, over + 1000]) {
    w.c.skip(h); await w.passAll();
    assert.deepEqual([w.count(A[0], 'slash_holds'), w.count(A[0], 'slash_ended'), w.hasFraudProof(A[0], b)], [1, 0, false]);
    assert.deepEqual(w.run(A[0]).list().map((r) => [r.start, r.round_id]), [[b.hex, RID]]);
  }
});

test('the door for one entry\'s bytes decodes a round\'s proofs once, and then only those of the entry asked for', async () => {
  const w = world(), ask = () => w.run(A[0]).entryBytesOf(RID, idOf(1)).bytes.map((b) => b.contract);
  for (const n of [1, 2, 3]) await w.hand(A[0], proofOf(n));
  const db = w.db(A[0]), prepare = db.prepare.bind(db); let read = 0;
  db.prepare = (sql) => { if (/^SELECT bytes FROM slash_entry_proofs WHERE round = \? AND id/.test(sql)) read++; return prepare(sql); };
  const own = [toHex(encodeEntryContract(entryOf(1)))];
  assert.deepEqual([ask(), read], [own, 3]);
  assert.deepEqual([ask(), read], [own, 4]);
});

test('a round without any closing keeps its proofs, also when its escrow is empty and its start row gone: a later bond\'s closing is its first and reads them', async () => {
  const w = world(), [b] = w.bonds, value = ESCROW - 1_000n;
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  // THE ESCROW SPENT WITH NO CLOSING, which no honest panel signs
  const built = escrowTableSpend({ escrow: { txid: fromHex(b.spendTxid).reverse(), vout: 2, value: ESCROW, script: escrowPanels.script }, tableId: fromHex(b.tableId), loadHeight: 410, payees: [{ value, script: scriptOfAddress('away'), pays: 'reserves' }], feeSats: 1_000n, version: 2 });
  const raw = serializeSpend({ ...built.tx, witnesses: [[new Uint8Array(64)]] }), txid = await w.c.send(toHex(raw));
  for (const p of PANEL) w.db(p).prepare('INSERT INTO slash_escrow_props (escrow, outputs_id, table_id, start, path, load_height, outputs, txid, made_ms) VALUES (?, ?, ?, ?, ?, 410, ?, ?, 0)')
    .run(`${b.spendTxid}:2`, toHex(slashEscrowOutputsId(built.outputs)), b.tableId, b.hex, 'release', encodeSlashEscrowOutputs(built.outputs), txid);
  w.c.mine(); w.c.skip(w.c.tip + 6); await w.passAll();
  const { kept, late } = await slashedLate(w);
  assert.equal(kept, 1);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const x = w.closings().find((y) => y.start === late.hex);
  assert.deepEqual([x.closing.first, x.named, x.pays], [null, [pid(proofOf(1))], { [playerOf(1)]: LOSS }]);
  w.c.skip(w.c.tip + 6); await w.passAll();
  assert.equal(w.count(A[0], 'slash_entry_proofs'), 0, 'and then they go');
});

test('a closing that a reorg takes back keeps the round\'s records', async () => {
  const w = world();
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  await toBuilt(w);
  await w.passAll(2);
  w.c.mine();
  const [m] = w.c.mined;
  w.c.skip(m.height + 4); await w.passAll();
  w.c.undo(m.txid);
  w.c.skip(m.height + 7); await w.passAll();
  for (const p of PANEL) assert.deepEqual([w.count(p, 'slash_entry_proofs'), w.count(p, 'slash_holds')], [1, 1]);
});

test('a seat whose tables are empty has the table and the proofs from the others by the close, and the closing goes out with its signature', async () => {
  const w = world(), up = [...A.slice(0, 3), ...B.slice(0, 3)], lost = B[2];
  for (const p of [A[3], B[3]]) w.doors.set(p.hex, () => null);
  await w.hand(A[0], proofOf(1));
  await w.hand(A[0], proofOf(2));
  await w.passAll(1, up);
  w.c.skip(415);
  w.wipe(lost);
  assert.deepEqual([w.count(lost, 'slash_tables'), w.count(lost, 'slash_entry_proofs')], [0, 0]);
  await toBuilt(w, CLOSE, up);
  await w.passAll(2, up);
  assert.equal(w.c.mempool.length, 1, 'three of each panel, the lost one among them');
  assert.deepEqual(w.kept(lost), [pid(proofOf(1)), pid(proofOf(2))].sort());
});

// A SECOND BOND THAT STARTS 40 BLOCKS LATER, its return open from block 476, and a first close at block 500
const LATE = { start: START + 40, spent: false }, LATE_CLOSE = 500;
const spendOf = (b, sequence, extra = []) => {
  const { tx } = holdReturnSpend({ hold: { txid: fromHex(b.hex).reverse(), vout: 0, value: BOND, script: b.script }, bondMaturity: 0, returnBlocks: sequence, toScript: scriptOfAddress('owner'), feeSats: 500n });
  return toHex(serializeSpend({ ...tx, outputs: [...extra, ...tx.outputs], witnesses: [[new Uint8Array(64)]] }));
};
/** That bond spent in block 480, the first one's closing due at block 506. */
async function lateSpent({ known = true, sequence = clocks.returnBlocks, table = false } = {}) {
  const bond = bondOf(2, { ...LATE, known }), w = world({ bonds: [bondOf(1), bond], close: LATE_CLOSE, tip: 470 });
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(479);
  const txid = await w.c.send(spendOf(bond, sequence, table ? [arbitrationCommitment(bond.table.proofId, LATE.start, fromHex(bond.tableId))] : []));
  w.c.mine();
  assert.equal(await w.c.txOut(bond.hex, 0), null);
  return { w, bond, txid };
}

test('a bond that went back to its owner blocks no closing, whether its fraud proof is read or not, and whatever its owner wrote into the return', async () => {
  await Promise.all([{}, { known: false }, { table: true }, { known: false, table: true }].map(async (how) => {
    const { w } = await lateSpent(how);
    for (let h = 482; h < LATE_CLOSE; h += 3) { w.c.skip(h); await w.passAll(); }
    await toBuilt(w, LATE_CLOSE);
    const said = await w.passAll();
    assert.equal(w.c.mempool.length, 1, `${JSON.stringify(how)}: ${waits(said)}`);
  }));
});

test('the round\'s last bond decides: no row of a closed escrow goes while another hold of the round is unspent, and each stays 31 days from its own spend; the entry proofs go with the first closing', async () => {
  const { w, bond, txid } = await lateSpent(), [first] = w.bonds;
  const again = w.c.undo(txid);                   // unspent for now
  for (let h = 482; h < LATE_CLOSE; h += 3) { w.c.skip(h); await w.passAll(); }
  await toBuilt(w, LATE_CLOSE);
  await w.passAll(2);
  w.c.mine();
  const at = async (h) => { w.c.skip(h); await w.passAll(); return [w.count(A[0], 'slash_entry_proofs'), w.db(A[0]).prepare('SELECT start FROM slash_holds WHERE over IS NULL ORDER BY height').all().map((r) => r.start)]; };
  assert.deepEqual(await at(660), [0, [first.hex, bond.hex]], 'the first one\'s 31 days are over, and its escrow is empty');
  w.c.mempool.push(again); w.c.mine();
  assert.equal(again.height, 661);
  assert.deepEqual(await at(665), [0, [first.hex, bond.hex]], 'its return is 5 deep');
  assert.deepEqual(await at(666), [0, [bond.hex]]);
  let last = 666; while (w.c.timeOf(last + 1) - w.c.timeOf(661) <= 31 * 86400) last++;
  assert.deepEqual(await at(last), [0, [bond.hex]]);
  assert.deepEqual(await at(last + 1), [0, []]);
  assert.deepEqual([w.count(A[0], 'slash_holds'), w.db(A[0]).prepare('SELECT start FROM slash_ended').all().map((r) => r.start)], [1, [first.hex]], 'the row of the one that went back stays, over, as on 2.0');
});

test('what spent a hold is read 6 blocks deep and kept; a reorg that takes the spend back drops it, and the hold is looked at again', async () => {
  const { w, bond, txid } = await lateSpent(), kept = () => { const r = w.db(A[0]).prepare('SELECT spent_txid AS t, spent_height AS h, spent_table AS n FROM slash_holds WHERE start = ?').get(bond.hex); return [r.t, r.h, r.n]; };
  w.c.skip(484); await w.passAll();
  assert.deepEqual(kept(), [null, null, null], '5 deep');
  w.c.skip(485); await w.passAll();
  assert.deepEqual(kept(), [txid, 480, 0]);
  const read = w.c.searched.length;
  await w.passAll();
  assert.equal(w.c.searched.length, read, 'once a block');
  assert.ok(w.c.searched.every(([from, to]) => to - from < 36));
  // MINED AGAIN THREE BLOCKS LATER, then not at all
  const again = w.c.undo(txid);
  w.c.tip = 488; w.c.mempool.push(again); w.c.mine(); assert.equal(again.height, 489);
  await w.passAll();
  assert.deepEqual(kept(), [null, null, null]);
  for (let h = 490; h < 497; h++) { w.c.skip(h); await w.passAll(); }
  assert.deepEqual(kept(), [txid, 489, 0]);
  w.c.undo(txid);
  w.c.skip(498); await w.passAll();
  assert.deepEqual(kept(), [null, null, null], 'unspent again');
});

test('a hold spent by a table this seat lacks is waited for without end, whether it is known to be of this round or could be', async () => {
  for (const known of [true, false]) {
    const { w } = await lateSpent({ known, sequence: clocks.holdBlocks, table: true });
    for (let h = 482; h < LATE_CLOSE; h += 3) { w.c.skip(h); await w.passAll(); }
    await toBuilt(w, LATE_CLOSE);
    assert.match(waits(await w.passAll()), known ? /the table that spent the hold .* is not read here/ : /this seat cannot read its proof, nor the table that spent it/);
    const spentSec = w.c.timeOf(480), was = w.c.timeOf;
    for (const past of [1, 365 * 86400]) {
      const tip = w.c.tip + 1;
      w.c.timeOf = (h) => (h < tip ? was(h) : spentSec + 31 * 86400 + past);
      w.c.mine(); await w.passAll(2);
      assert.equal(w.c.mempool.length, 0, `known ${known}, 31 days and ${past} s: what it paid is not known`);
    }
  }
});

test('point 5: how the table read a run decides, and nothing a signer holds alone: with five FINALs at one signer for a run the table read by five signatures all build one closing', async () => {
  const run = (n, score) => toHex(runOf(resultOf(n, score))), [low, high] = [700, 900].sort((a, b) => (run(1, a) < run(1, b) ? -1 : 1));
  // counted run and how it was read, the proof one signer holds -> the run read
  const cases = [['signatures', high, high, high], ['signatures', low, high, high], ['signatures', high, low, low], ['finals', low, high, low], ['finals', high, low, low]];
  await Promise.all(cases.flatMap((c) => [[...c, CLOSE - 1], [...c, CLOSE + 9]]).map(async ([read, countedRun, provenRun, stands, seen]) => {
    const asked = [], w = world({ bonds: [bondOf(1, { over: { counted: [counted(1, countedRun, read)] } })], lossesOn: everyRunLoses(asked) }), p = pid(proofOf(1, provenRun)), late = seen > CLOSE;
    const name = `${read} ${countedRun === low ? 'low' : 'high'}, proof ${provenRun === low ? 'low' : 'high'}, seen at ${seen}`;
    await w.passAll();
    const hold = () => w.db(A[2]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, p, proofOf(1, provenRun), seen);
    if (!late) hold();
    w.c.skip(CLOSE + 5); await w.passAll();
    if (late) hold();
    w.c.skip(BUILT);
    await w.passAll(1, [A[2]]);
    assert.deepEqual([...new Set(asked.map((a) => a.entries[0].runId))], [run(1, stands)], name);
    await w.passAll(2);
    assert.deepEqual(new Set(asked.map((a) => a.entries[0].runId)), new Set(late ? [run(1, stands), run(1, countedRun)] : [run(1, stands)]), name);
    const signed = PANEL.flatMap((s) => w.db(s).prepare('SELECT outputs FROM slash_escrow_props WHERE signature IS NOT NULL').all().map((r) => decodeSlashEscrowOutputs(new Uint8Array(r.outputs))));
    const over = signed.filter((o) => o.closing.proofs.length), without = signed.filter((o) => !o.closing.proofs.length), ids = (list) => new Set(list.map((o) => toHex(slashEscrowOutputsId(o)))).size;
    assert.deepEqual([over.length, ids(over), ids(without)], [8, 1, late ? 1 : 0], `${name}: every signer signed the closing over the proof, and one set of proofs is one closing`);
    w.c.mine();
    const [x] = w.closings();
    assert.deepEqual(x.pays, { [playerOf(1)]: LOSS });
    if (!late) assert.deepEqual(x.named, [p], name);
  }));
});

test('a version 2 table that holds nothing back has no closing: its escrow is spent as one of version 1, and it closes no door and blocks no other bond', async () => {
  const entry = { entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }, w = world({ bonds: [bondOf(1, { over: { heldSats: 0n, entries: [entry] } })] });
  assert.equal((await w.hand(A[0], proofOf(1))).status, 503);
  w.c.skip(BUILT); await w.passAll(2); w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.version, x.closing, x.locktime, x.outputs[0].pays], [2, null, 0, 'player_carrier']);
});

test('a signer that never answers holds up neither the pass that hands proofs in and takes them, nor any other signer', async () => {
  const w = world({ own: (p) => (p === A[0] ? [1, 2, 3].map((n) => proofOf(n)) : []) }), slow = A[1];
  let hung = 0;
  w.doors.set(slow.hex, (u, body, method) => { if (u.pathname !== '/slash-entry-proofs') return undefined; hung++; return new Promise(() => {}); });
  const others = PANEL.filter((p) => p !== slow), pass = (p) => Promise.race([w.run(p).pass(), new Promise((_, no) => { setTimeout(() => no(new Error('the pass waits')), 5000).unref(); })]);
  const settle = () => new Promise((r) => { setTimeout(r, 300); });
  for (const p of others) await pass(p);
  await settle();
  assert.ok(hung > 0);
  for (const p of others) assert.equal(w.kept(p).length, 3, 'the others have them');
  w.c.skip(CLOSE + 1);
  for (const p of others) await pass(p);
  await settle();
  const asks = hung;
  for (const p of others) await pass(p);
  await settle();
  assert.equal(hung, asks, 'one question at a time');
});

test('while a closing waits for the proofs it names, one signer\'s answers share one time limit', async () => {
  const w = world(), bad = A[0], signals = new Set();
  await w.passAll();
  w.c.skip(CLOSE + 5); await w.passAll();
  for (const n of [1, 2, 3]) w.late(bad, n, CLOSE + 9);
  w.c.skip(BUILT);
  await w.passAll(1, [bad]);
  let asks = 0;
  w.doors.set(bad.hex, (u, body, method, signal) => { if (u.pathname === '/slash-entry-proofs') { asks++; signals.add(signal); } return undefined; });
  await w.passAll(1, [A[1]]);
  assert.deepEqual([asks, signals.size, w.kept(A[1]).length], [4, 1, 3], 'the list and three proofs');
});

/** 256 entries, each proven by the round's certificate and by its FINALs, and what their losses are. */
// Built once: its 1,285 signatures serve both tests of this round (kanban #7728).
let largest = null;
const largestRound = () => largest ??= buildLargestRound();
function buildLargestRound() {
  const entries = range(256).map((n) => ({ ...entryOf(1), playerPubkey: taggedHash('ARENA/test/Wide', Uint8Array.of(n)), worldSecret: taggedHash('ARENA/test/WideSecret', Uint8Array.of(n)) }));
  const ids = entries.map((e) => entryId(e)), set = lockSetOf({ roundId: ROUND, entries: ids }), atMs = contract.entryCloseMs + 10n;
  const certificate = encodeLockSetCertificate({ set, sigs: committee.slice(0, 5).sort((a, b) => compareBytes(a.key, b.key)).map((s) => ({ key: s.key, atMs, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs }), s.secret) })) });
  const own = entries.flatMap((e, i) => {
    const entry = encodeEntryContract(e), result = { ...resultOf(1), playerPubkey: e.playerPubkey }, finals = committee.slice(0, 5).map((s) => signFinalSig({ roundId: ROUND, entryId: ids[i], runId: runOf(result), signerPubkey: s.key, signedAtMs: windowsOf(contract).finalAfterMs + 1n }, (d) => schnorr.sign(d, s.secret)));
    return [encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry, certificate }), encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry, result: encodePlayerResult(result), finals })];
  });
  const byId = new Map(entries.map((e, i) => [toHex(ids[i]), toHex(e.playerPubkey)]));
  const lossesOn = async ({ entries: read }) => ({ ok: true, losses: new Map(read.filter((e) => e.runId).map((e) => [byId.get(e.entryId), 1_000_000n])), entryIds: new Map(read.map((e) => [byId.get(e.entryId), fromHex(e.entryId)])) });
  return { own, lossesOn };
}

test('the largest round closes: 256 entries, each proven by the round\'s certificate and by its FINALs, handed in by one seat and signed by three holders', async () => {
  const holders = HOLDERS.map(([p]) => p), { own, lossesOn } = largestRound();
  const w = world({ bonds: [bondOf(1, { bare: true })], holders, own: (p) => (p === holders[0] ? own : []), lossesOn });
  const all = async (list) => { for (let i = 0; i < 1200 && !list.every((p) => w.kept(p).length === 512); i++) await new Promise((r) => { setTimeout(r, 50); }); return list.map((p) => w.kept(p).length); };
  const t0 = Date.now(), posts = () => w.asked.filter((x) => x === 'POST /slash-entry-proofs').length;
  await w.passAll();
  assert.deepEqual(await all(holders), [512, 512, 512, 512]);
  await w.quiet();
  console.log(`  512 proofs handed to three signers in ${Date.now() - t0} ms, ${posts()} posts`);
  w.db(holders[1]).exec('DELETE FROM slash_entry_proofs');   // it takes them all again after the close
  w.c.skip(CLOSE); await w.passAll();
  assert.deepEqual(await all([holders[1]]), [512]);
  w.c.skip(CLOSE + 5); await w.passAll();
  w.c.skip(BUILT + 1); await w.passAll(2);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.named.length, Object.keys(x.pays).length, Object.values(x.pays).reduce((a, b) => a + b, 0n)], [512, 256, 256_000_000n]);
  assert.equal(posts(), 512 * 3, 'each proof once to each signer');
});

// ---- WHICH TABLE SPENT A HOLD ----
const spentWith = (table, start = START + 1) => bondOf(2, { start, spent: false, over: table });
const heldBy = (value) => ({ outputs: [{ value: 700n + (ESCROW - value), script: scriptOfAddress('filer'), pays: 'filer' }, { value, script: escrowPanels.script, pays: 'escrow' }], heldSats: value });
/** The hold's real spend by a table of bond `b`, as t of each panel signed it. */
const releaseOf = (b) => {
  const spend = holdSlashSpend({ path: 'release', hold: { txid: fromHex(b.hex).reverse(), vout: 0, value: BOND, script: b.script }, proofId: b.table.proofId, slashHeight: b.start - 1, table: b.table, tableId: fromHex(b.tableId), clocks });
  return toHex(serializeSpend({ ...spend.tx, witnesses: [[new Uint8Array(64)]] }));
};
const ownTable = (w, p, b) => w.db(p).prepare("INSERT OR REPLACE INTO slash_spends (start, path, table_id, tbl, txid, fee, made_ms) VALUES (?, 'release', ?, ?, ?, 0, 0)").run(b.hex, b.tableId, b.bytes, b.spendTxid);

test('a table that honest members signed for two dishonest ones, who send it and show it to nobody, is read by every honest seat, and both escrows of the round close', async () => {
  const X = spentWith({}), Y = spentWith(heldBy(ESCROW - 1n)), holders = HOLDERS.map(([p]) => p), bad = [A[2], A[3]], members = PANEL.filter((p) => !bad.includes(p)), honest = [...members, ...holders];
  const w = world({ bonds: [bondOf(1), X], holders });
  for (const p of members) { w.start(p); ownTable(w, p, Y); }
  for (const p of bad) w.doors.set(p.hex, () => null);
  for (const p of [A[0], B[0], B[1], B[2]]) w.db(p).prepare("INSERT INTO slash_release_props (start, table_id, tbl, pegins, signature, made_ms, via) VALUES (?, ?, ?, '[]', ?, 0, ?)").run(X.hex, X.tableId, X.bytes, new Uint8Array(64), A[2].hex);
  assert.equal(await w.c.send(releaseOf(X)), X.spendTxid);
  w.c.mine();
  await w.hand(A[0], proofOf(1));
  for (let h = 412; h < CLOSE; h += 2) { w.c.skip(h); await w.passAll(1, honest); }
  assert.deepEqual(honest.map((p) => (w.db(p).prepare('SELECT table_id FROM slash_confirmed WHERE start = ?').get(X.hex) || {}).table_id), honest.map(() => X.tableId));
  await toBuilt(w, CLOSE, honest);
  const closed = () => w.c.mined.filter((m) => m.tx.locktime).length;
  for (let i = 0; i < 40 && closed() < 2; i++) { await w.passAll(1, honest); w.c.mine(); }
  assert.equal(closed(), 2);
});

test('a table read at one confirmation and taken back by a reorg counts for nothing: the player gets 101,000 sat once, from the table the chain holds then, also after a restart', async () => {
  const none = bondOf(1, { spent: false, over: { heldSats: 0n, outputs: [{ value: 990_000n, script: scriptOfAddress('res'), pays: 'reserves' }] } });
  const pays = bondOf(1, { spent: false, over: { heldSats: 0n, entries: [{ entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }], outputs: [{ value: 990_000n, script: scriptOfAddress('car'), pays: 'player_carrier' }] } });
  for (const restart of [false, true]) {
    const w = world({ bonds: [none, bondOf(2, { start: START + 1 })] }), all = (b) => { for (const p of PANEL) ownTable(w, p, b); };
    all(none);
    const txid = await w.c.send(releaseOf(none));
    for (let i = 0; i < 5; i++) { w.c.mine(); await w.passAll(); }
    assert.equal((await w.run(A[0]).confirmedOf(none.hex)).tableId, none.tableId, 'read, 5 deep');
    w.c.undo(txid);
    await w.c.send(releaseOf(pays)); w.c.mine(); all(pays);
    if (restart) for (const p of PANEL) w.start(p);
    await w.hand(A[0], proofOf(1));
    await w.passAll();
    await toBuilt(w, CLOSE + 1);
    await w.passAll(); w.c.mine();
    const [x] = w.closings().filter((c) => c.closing);
    assert.deepEqual(x.pays, {}, 'what the first bond paid is taken off');
  }
});

test('after a reorg to another table the closing spends the escrow that one left', async () => {
  const X = bondOf(1, { spent: false, over: heldBy(ESCROW - 1n) }), Y = bondOf(1, { spent: false }), w = world({ bonds: [X] });
  for (const p of PANEL) ownTable(w, p, X);
  const txid = await w.c.send(releaseOf(X));
  for (let i = 0; i < 3; i++) { w.c.mine(); await w.passAll(); }
  assert.equal(w.run(A[0]).served(X.hex).escrow.tableId, X.tableId);
  w.c.undo(txid);
  await w.c.send(releaseOf(Y)); w.c.mine();
  for (const p of PANEL) ownTable(w, p, Y);
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  await toBuilt(w);
  await w.passAll();
  assert.deepEqual(w.c.mempool.map((m) => m.spends), [[`${Y.spendTxid}:2`]]);
});

test('the closing of an escrow confirmed after the close + 6 names the block of the escrow', async () => {
  const w = world({ bonds: [bondOf(1, { at: BUILT + 4 })] });
  await w.hand(A[0], proofOf(1));
  await toBuilt(w);
  for (let h = BUILT + 4; h <= BUILT + 9; h++) { w.c.skip(h); await w.passAll(); }
  await w.passAll(); w.c.mine();
  assert.deepEqual(w.closings().map((x) => x.loadHeight), [BUILT + 4]);
});

test('the 40th stranger of the census is asked for a confirmed table too, 32 a block', async () => {
  const strangers = range(40).map((i) => person(120 + i)), late = A[1], X = spentWith({});
  const w = world({ bonds: [X], seats: [late], started: strangers.map((p, i) => ({ pubkey: p.key, txid: b32(200 + i), vout: 0, bondSats: String(BOND), advert: {} })) });
  await w.passAll();
  await w.c.send(releaseOf(X));
  w.doors.set(strangers[39].hex, (u) => (u.pathname === '/slash-release' ? { confirmed: { path: 'release', table: toHex(X.bytes) } } : undefined));
  const asks = [];
  for (let i = 0; i < 2; i++) { w.c.mine(); const had = w.asked.length; await w.run(late).confirmedOf(X.hex); asks.push(w.asked.length - had); }
  assert.ok(asks[0] === 32 && asks[1] > 0 && asks[1] <= 32, `${asks}`);
  assert.equal((await w.run(late).confirmedOf(X.hex)).tableId, X.tableId);
  w.doors.clear(); w.start(late); await w.passAll();
  const had = w.asked.length;
  assert.equal(await w.run(late).confirmedOf(X.hex), null);
  assert.equal(w.asked.length, had, 'once a block');
});

test('a table whose outputs are all spent before it is 6 deep is read on from its block, and kept', async () => {
  const b = bondOf(1, { spent: false, over: { heldSats: 0n, outputs: [{ value: 990_000n, script: scriptOfAddress('car'), pays: 'player_carrier' }] } }), w = world({ bonds: [b], seats: [A[0]] });
  ownTable(w, A[0], b);
  await w.c.send(releaseOf(b)); w.c.mine();
  const read = async () => { const got = await w.run(A[0]).confirmedOf(b.hex); return got && [got.tableId, got.deep]; };
  assert.deepEqual(await read(), [b.tableId, false]);
  await w.c.send(toHex(serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: fromHex(b.spendTxid).reverse(), vout: 1, sequence: 0xffffffff }], outputs: [{ value: 980_000n, script: scriptOfAddress('next') }], witnesses: [[new Uint8Array(64)]] })));
  w.c.mine();
  assert.equal(await w.c.txOut(b.spendTxid, 1), null);
  assert.deepEqual(await read(), [b.tableId, false]);
  w.c.mine(); w.c.skip(w.c.tip + 3);
  assert.deepEqual(await read(), [b.tableId, true]);
});

// ---- A CLOSING THAT WAITS ----
const sizeOf = (w, p) => JSON.stringify(w.run(p).served(w.bonds[0].hex)).length;
const closingRows = (w, p) => w.db(p).prepare('SELECT COUNT(*) AS n FROM slash_escrow_props').get().n;

test('the largest round waits 30 days for two of a panel: one closing a week at each signer, one of them with its bytes, and it goes out when they are back', async () => {
  const { own, lossesOn } = largestRound(), w = world({ lossesOn }), away = [B[2], B[3]], up = PANEL.filter((p) => !away.includes(p));
  await w.passAll();
  for (const p of up) { const put = w.db(p).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, 400, 1)'); for (const bytes of own) put.run(RID, pid(bytes), bytes); }
  for (const p of away) w.doors.set(p.hex, () => null);
  for (const h of [CLOSE, CLOSE + 5, BUILT]) { w.c.skip(h); await w.passAll(1, up); }
  await w.passAll(1, up);
  const one = sizeOf(w, A[0]);
  for (const h of [BUILT + 6, BUILT + 12, BUILT + 18]) { w.c.skip(h); await w.passAll(1, up); }
  assert.deepEqual([closingRows(w, A[0]), sizeOf(w, A[0])], [1, one], 'no new one an hour');
  for (let week = 1; week <= 4; week++) { w.c.skip(BUILT + week * CLOSING_STEP_BLOCKS); await w.passAll(2, up); }
  console.log(`  GET /slash-release: ${one} bytes with one closing of 512 proofs, ${sizeOf(w, A[0])} after 30 days`);
  assert.deepEqual([closingRows(w, A[0]), w.run(A[0]).served(w.bonds[0].hex).escrow.proposals.filter((p) => p.outputs).length], [5, 1]);
  assert.ok(sizeOf(w, A[0]) < one + 4 * 2500);
  assert.equal(w.c.mempool.length, 0);
  for (const p of away) w.doors.delete(p.hex);
  for (let i = 0; i < 4 && !w.c.mempool.length; i++) { w.c.mine(); await w.passAll(); }
  assert.equal(w.c.mempool.length, 1);
});

test('what one dishonest member adds: a proof more each pass is one short row each, and the same closing at other load heights is none', async () => {
  let reads = 0;
  const w = world({ federationsAt: () => { reads++; return ROOMY; } }), bad = B[3], down = B[2], honest = PANEL.filter((p) => p !== bad && p !== down), b = w.bonds[0];
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.doors.set(down.hex, () => null);
  w.c.skip(CLOSE + 5); await w.passAll(1, honest);
  w.c.skip(BUILT); await w.passAll(2, honest);
  let height = BUILT, tried = 0;
  w.doors.set(bad.hex, (u) => {
    if (u.pathname !== '/slash-release') return undefined;
    const said = w.run(bad).served(b.hex);
    tried++;
    return { ...said, escrow: { ...said.escrow, proposals: said.escrow.proposals.map((p) => {
      if (height === BUILT || !p.outputs) return { ...p, own: null, signatures: [] };
      const d = { ...decodeSlashEscrowOutputs(fromHex(p.outputs)), loadHeight: height };
      return { ...p, outputsId: toHex(slashEscrowOutputsId(d)), loadHeight: height, outputs: toHex(encodeSlashEscrowOutputs(d)), own: null, signatures: [] };
    }) } };
  });
  const before = sizeOf(w, A[0]);
  assert.equal(closingRows(w, A[0]), 1);
  for (let n = 2; n <= 8; n++) { w.late(bad, n, CLOSE + 9); await w.run(bad).pass(); w.c.mempool.length = 0; await w.passAll(1, honest); }
  await w.passAll(1, honest);
  assert.equal(closingRows(w, A[0]), 8, 'each larger set is signed');
  const proposals = w.run(A[0]).served(b.hex).escrow.proposals;
  assert.deepEqual(proposals.map((p) => !!p.outputs), [...range(7).map(() => false), true]);
  console.log(`  7 sets more: ${sizeOf(w, A[0]) - before} bytes, a short row has at most ${Math.max(...proposals.slice(0, 7).map((p) => JSON.stringify(p).length))}`);
  w.db(A[1]).exec('DELETE FROM slash_escrow_props'); reads = 0;
  await w.run(A[1]).pass();
  assert.ok(reads > 0 && reads <= 3, `${reads} built: a row without its bytes is passed over`);
  w.c.skip(BUILT + 5); tried = 0;
  for (height = BUILT - 6; height < BUILT + 6; height++) if (height !== BUILT) await w.run(A[0]).pass();
  assert.ok(tried >= 11, `${tried}`);
  assert.equal(closingRows(w, A[0]), 8);
  assert.equal(w.c.mempool.length, 0);
});

test('a closing that waits on a record of its height is built a week further on, and not before', async () => {
  const pending = ROOMY.map((f) => (f.federation === fedB ? { ...f, reserveKey: null, reservePending: true } : f)), closed = ROOMY.map((f) => (f.federation === fedB ? { ...f, status: 'CLOSED' } : f));
  const w = world({ federationsAt: (h) => (h < BUILT + 100 ? pending : closed) });
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  await toBuilt(w);
  assert.match(waits(await w.passAll()), /reserve key of federation .* is not read here yet/);
  w.c.skip(BUILT + CLOSING_STEP_BLOCKS - 1); await w.passAll(2);
  assert.deepEqual([w.c.mempool.length, closingRows(w, A[0])], [0, 0]);
  w.c.mine(); await w.passAll(2);
  assert.equal(w.c.mempool.length, 1);
});

test('signers that come to a closing hours apart sign the same bytes', async () => {
  const w = world();
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  for (let h = CLOSE; h < BUILT; h++) { w.c.skip(h); await w.passAll(); }
  for (const [i, p] of PANEL.entries()) { w.c.skip(BUILT + 7 * i); await w.passAll(1, [p]); if (w.c.mempool.length) break; }
  await w.passAll();
  assert.deepEqual([w.c.mempool.length, ...PANEL.map((p) => closingRows(w, p))], [1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

test('a seat that was away reads the closing that confirmed from its peers\' spends, when it is not the newest they signed', async () => {
  const w = world(), away = A[1], up = PANEL.filter((p) => p !== away);
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.db(away).exec('DELETE FROM slash_entry_proofs');
  await toBuilt(w, CLOSE, up);
  await w.passAll(1, up);
  const [first] = w.c.mempool;
  w.late(A[0], 2, CLOSE + 9);
  await w.passAll(2, up);
  assert.deepEqual([w.c.mempool.length, ...up.map((p) => closingRows(w, p))], [1, ...up.map(() => 2)], 'a larger one is signed after it');
  w.c.mine(); await w.passAll(1, up);
  const said = w.run(A[0]).served(w.bonds[0].hex).escrow;
  assert.equal(said.proposals.find((p) => p.txid === first.txid).outputs, null);
  await w.passAll(1, [away]);
  assert.equal(w.db(away).prepare('SELECT txid FROM slash_escrow_chain').get().txid, first.txid);
});

test('a seat whose node hands out no old blocks says so once in its log and at its door, in words to act on, and goes on once it reads them', async () => {
  const { w, bond } = await lateSpent(), said = () => w.logs.filter((l) => /cannot see what spent/.test(l)).length, spenderOf = w.c.spenderOf;
  let pruned = true;
  w.c.spenderOf = async (...asked) => { if (pruned) throw new Error('the chain bridge serves raw blocks only (verbosity 0)'); return spenderOf(...asked); };
  w.start(A[0]);
  for (const h of [485, 486]) { w.c.skip(h); await w.passAll(2, [A[0]]); }
  assert.deepEqual([said(), w.run(A[0]).served(w.bonds[0].hex).waits], [0, undefined], 'two blocks: a question may fail');
  for (let h = 487; h < LATE_CLOSE; h++) { w.c.skip(h); await w.passAll(1, [A[0]]); }
  assert.equal(said(), 1);
  const [text, ...more] = w.run(A[0]).served(w.bonds[0].hex).waits;
  assert.deepEqual(more, []);
  assert.match(text, new RegExp(`${bond.hex}:0, so it signs no closing of that round.*blocks from \\d+ on.*prune=0`));
  pruned = false;
  w.c.mine(); await w.passAll(1, [A[0]]);
  assert.equal(w.run(A[0]).served(w.bonds[0].hex).waits, undefined);
  for (let h = LATE_CLOSE; h <= LATE_CLOSE + 6; h++) { w.c.skip(h); await w.passAll(); }
  await w.passAll();
  assert.equal(w.c.mempool.length, 1);
});

test('two escrows of one round count a block once for that warning; it stays while one of them is open and goes with the last', async () => {
  const late = bondOf(3, LATE), w = world({ bonds: [bondOf(1), bondOf(2, { start: START + 1 }), late], close: LATE_CLOSE, tip: 470 }), spenderOf = w.c.spenderOf;
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(479);
  await w.c.send(spendOf(late, clocks.returnBlocks));
  w.c.mine();
  w.c.spenderOf = async () => { throw new Error('the chain bridge serves raw blocks only (verbosity 0)'); };
  w.start(A[0]);
  w.c.spenderOf = spenderOf;
  const warned = () => w.bonds.slice(0, 2).map((b) => (w.run(A[0]).served(b.hex).waits || []).length);
  for (const [h, n] of [[485, 0], [486, 0], [487, 1]]) { w.c.skip(h); await w.passAll(2); assert.deepEqual(warned(), [n, n], `block ${h}`); }
  const seen = new Map();
  for (let h = LATE_CLOSE; h < LATE_CLOSE + 30 && w.closings().length < 2; h++) {
    w.c.skip(h); await w.passAll();
    if (w.c.mempool.length) { w.c.mine(); h = w.c.tip; await w.passAll(); }
    seen.set(w.closings().length, warned());
  }
  assert.deepEqual([...seen], [[0, [1, 1]], [1, [1, 1]], [2, [0, 0]]]);
});

test('E7: two bonds of one round pay 101,000 sat in all; the second closing names the first, and a proof after the first close counts for neither', async () => {
  const asked = [], w = world({ bonds: [bondOf(1), bondOf(2, { start: START + 1 })], lossesOn: everyRunLoses(asked) });
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  w.c.skip(CLOSE);
  assert.equal(w.c.timeOf(CLOSE) < w.c.timeOf(START + 1) + SLASH_CLOSE_SEC, true, 'the second bond is not at its close yet');
  assert.equal((await w.hand(A[0], proofOf(2))).status, 409, 'the round\'s door is the first bond\'s');
  for (let h = CLOSE; h < BUILT; h++) { w.c.skip(h); await w.passAll(); }
  w.c.skip(BUILT + 1);
  const said = await w.passAll(2);
  assert.equal(w.c.mempool.length, 1, 'the first bond\'s only');
  assert.match(waits(said), /the escrow of the earlier hold .* is open/);
  w.c.mine();
  const at = w.c.tip;
  await w.passAll();
  for (const p of PANEL) w.db(p).exec('UPDATE slash_escrow_chain SET height = 1');   // as after a reorg that mined it again later: its height is read off the chain, not kept
  for (let h = at; h < at + 5; h++) { w.c.skip(h); assert.match(waits(await w.passAll()), /is not 6 blocks deep/); assert.equal(w.c.mempool.length, 0); }
  w.c.skip(at + 5); await w.passAll(2);
  w.c.mine();
  const [x, y] = w.closings();
  assert.deepEqual([x.start, y.start], w.bonds.map((b) => b.hex));
  assert.deepEqual([x.pays, y.pays], [{ [playerOf(1)]: LOSS }, {}], '101,000 sat, once');
  assert.deepEqual([y.closing.first && toHex(y.closing.first), y.named], [toHex(slashEscrowOutputsId(x)), []]);
  assert.equal(y.outputs.every((o) => o.pays === 'reserves'), true, 'all of the second to the reserves');
  assert.equal(new Set(asked.map((a) => JSON.stringify(a))).size, 1, 'one reading, the first closing\'s');
});

/** Both bonds of the round closed, one after the other, over the proofs `ns`: the two closings as they are on the chain. */
async function bothClosed(w, ns = [1]) {
  for (const n of ns) await w.hand(A[0], proofOf(n));
  await w.passAll();
  for (let h = CLOSE; h <= BUILT + 1; h++) { w.c.skip(h); await w.passAll(); }
  await w.passAll(); w.c.mine();
  w.c.skip(w.c.tip + 5); await w.passAll(2); w.c.mine();
  return w.closings();
}

test('A4, H1: a first closing with half the money names the full owed amounts, and a later bond pays the other half without any proof', async () => {
  const most = 1_500_000_000n, all = { [playerOf(1)]: most }, half = (x) => { assert.ok(x.pays[playerOf(1)] <= ESCROW * 1000n && x.pays[playerOf(1)] > 0n); return x.pays[playerOf(1)]; };
  const asked = [], costs = (one = asked) => async (x) => { one.push(1); return { ok: true, losses: new Map([[playerOf(1), most]]), entryIds: new Map([[playerOf(1), entryId(entryOf(1))]]) }; };
  const w = world({ bonds: [bondOf(1), bondOf(2, { start: START + 1 })], lossesOn: costs() }), [x, y] = await bothClosed(w);
  assert.deepEqual([x.owes, y.owes, y.named, y.closing.proven], [all, { [playerOf(1)]: most - half(x) }, [], []]);
  assert.equal(half(x) + y.pays[playerOf(1)], most, 'the loss, once, over both');
  // LONG AFTER, the first bond's row and every proof gone: the first closing's bytes say what is owed
  const v = world({ lossesOn: costs([]) });
  await firstClosed(v);
  for (const p of PANEL) v.db(p).exec('DELETE FROM slash_entry_bytes');
  const { kept } = await slashedLate(v);
  assert.equal(kept, 0);
  assert.equal(v.c.mempool.length, 1);
  v.c.mine();
  const [f, g] = v.closings();
  assert.deepEqual([f.owes, half(f) + g.pays[playerOf(1)]], [all, most]);
});

// ---- TWO OFFENCES OF ONE ROUND (rulings, #6134 comments 19740 and 19744) ----
/** What a seat's judge says of a bond slashed for the false run of player `n`, which costs the players of `costs` (entry -> msat). */
const cheated = (n, costs) => ({ offence: 'X', playerPubkey: b32(0xa0 + n), contradictedRunId: toHex(runOf(resultOf(n))), replayed: { outcome: 'FAILED', score: 0 }, costs });
/** The losses of `held`, read as a seat reads them: over entries whose contract and result the round's seats (`shows`, changed by the test) or `shown` give. */
const costsOf = (shows = { rows: [] }) => async ({ contract: c, rid, held, entries, shown }) => {
  const read = entriesAsRead({ entries, rows: shows.rows, shown, contract: c, rid });
  if (!read.ok) return read;
  const ns = Object.keys(held.costs).map(Number).filter((n) => entries.some((e) => e.entryId === idOf(n)));
  return { ok: true, losses: new Map(ns.map((n) => [playerOf(n), held.costs[n]])), entryIds: new Map(ns.map((n) => [playerOf(n), entryId(entryOf(n))])), bytes: read.bytes };
};
const sums = (list) => list.reduce((o, x) => { for (const [k, v] of Object.entries(x.pays)) o[k] = (o[k] || 0n) + v; return o; }, {});

test('H2: offence 1, small and in one entry, is closed first; offence 2 harms player B: B is paid from the second bond', async () => {
  const w = world({ bonds: [bondOf(1, { held: cheated(3, { 1: 500_000_000n }) }), bondOf(2, { start: START + 1, held: cheated(4, { 2: LOSS }) })], lossesOn: costsOf() });
  const [x, y] = await bothClosed(w, [1, 2]);
  assert.deepEqual([x.pays, y.pays, y.named, y.closing.proven, y.closing.missing], [{ [playerOf(1)]: 500_000_000n }, { [playerOf(2)]: LOSS }, [], [], []]);
  assert.notDeepEqual(x.closing.offence, y.closing.offence);
  assert.deepEqual(x.closing.proven.map((e) => [toHex(e.entryId), toHex(e.runId), e.read]), [1, 2].map((n) => [idOf(n), toHex(runOf(resultOf(n))), 'finals']).sort(), 'the first closing names both entries with their runs');
});

test('H2: two offences that harm one entry by 500 and 800 pay 800 in all, whichever is closed first', async () => {
  for (const [first, second] of [[500_000_000n, 800_000_000n], [800_000_000n, 500_000_000n]]) {
    const w = world({ bonds: [bondOf(1, { held: cheated(3, { 1: first }) }), bondOf(2, { start: START + 1, held: cheated(4, { 1: second }) })], lossesOn: costsOf() });
    const said = await bothClosed(w, [1]);
    assert.equal(said.length, 2);
    assert.deepEqual(sums(said), { [playerOf(1)]: 800_000_000n }, `${first} first`);
  }
});

test('H3: two bonds that started in one block for two kinds of offence have one order at every signer: the second waits until the first closing is 6 deep, and the entry gets the larger loss', async () => {
  // two bonds whose node keys and whose proofs sort the other way round: each kind by an order of its own would leave both first, or both second
  const pairs = range(8).flatMap((i) => range(8).map((j) => [bondOf(i + 1), bondOf(j + 1)])).filter(([a, b]) => a.node < b.node && toHex(a.table.proofId) > toHex(b.table.proofId));
  const [low, high] = pairs[0], claim = (costs) => ({ offence: OFF_TABLE_CLAIM, playerPubkey: null, proof: { signedResultId: b32(0x5c) }, spends: [], costs });
  for (const [one, two] of [[cheated(3, { 1: 500_000_000n }), claim({ 1: 800_000_000n })], [claim({ 1: 800_000_000n }), cheated(3, { 1: 500_000_000n })]]) {
    const w = world({ bonds: [bondOf(high.n, { held: two }), bondOf(low.n, { held: one })], lossesOn: costsOf() });
    await w.hand(A[0], proofOf(1));
    await w.passAll();
    for (let h = CLOSE; h <= BUILT; h++) { w.c.skip(h); await w.passAll(); }
    const said = await w.passAll();
    assert.deepEqual([w.c.mempool.length, w.c.mempool[0].spends[0].split(':')[0]], [1, w.bonds[1].spendTxid], 'the lower node key first');
    assert.match(waits(said), /the escrow of the earlier hold .* is open/);
    w.c.mine();
    for (let i = 1; i < 6; i++) { assert.match(waits(await w.passAll()), /is not 6 blocks deep/); assert.equal(w.c.mempool.length, 0, `${i} deep`); w.c.mine(); }
    await w.passAll(2); w.c.mine();
    assert.deepEqual([w.closings().length, sums(w.closings())], [2, { [playerOf(1)]: 800_000_000n }]);
  }
});

test('two closings with equal offence hashes are one offence at every seat, with and without the fraud proof', async () => {
  for (const proof of [true, false]) {
    const w = world({ bonds: [bondOf(1, { held: cheated(3, { 1: LOSS }) })], lossesOn: costsOf() }), [first] = w.bonds;
    await firstClosed(w);
    const { said } = await slashedLate(w, { held: cheated(3, { 1: LOSS, 2: LOSS }), before: () => { first.known = proof; for (const p of PANEL) w.db(p).exec('DELETE FROM slash_entry_bytes'); } });
    assert.equal(w.c.mempool.length, 1, waits(said));
    w.c.mine();
    const [x, y] = w.closings();
    assert.deepEqual([toHex(y.closing.offence), y.owes, y.closing.missing], [toHex(x.closing.offence), {}, []], 'the loss the first one named is paid: no entry is read again, and none is missing');
  }
});

test('kanban #7530: a late bond\'s signers read its losses beside the pass during its 30 days, and that reading is asked as at the door', async () => {
  const how = [], reader = costsOf();
  const w = world({ bonds: [bondOf(1, { held: cheated(3, { 1: LOSS }) })], lossesOn: (x) => { how.push(x.atDoor); return reader(x); } });
  await firstClosed(w);
  const from = how.length;
  w.c.skip(w.c.tip + 1);
  const late = bondOf(2, { start: w.c.tip + 1, held: cheated(4, { 2: LOSS }) });
  w.c.skip(late.at); w.slash(late); w.c.skip(late.at + 6); await w.passAll();
  assert.ok(how.length > from && how.slice(from).every((atDoor) => atDoor === true), `${how.length - from} readings, long before its close: ${how.slice(from)}`);
});

/** A bond slashed for an offence that cost player 2, long after the first closing fixed entries 1 and 2; `before` it is slashed nobody but who `has` them holds entry 2's bytes. */
async function secondOffence({ has = [], onChain = true } = {}) {
  const shows = { rows: [] }, w = world({ bonds: [bondOf(1, { held: cheated(3, { 1: 500_000_000n }) })], lossesOn: costsOf(shows) }), lost = PANEL.filter((p) => !has.includes(p));
  await w.hand(A[0], proofOf(2));
  await firstClosed(w);
  assert.ok(PANEL.every((p) => w.count(p, 'slash_entry_bytes') === 2 && w.count(p, 'slash_entry_proofs') === 0), 'every signer kept what it read, and the proofs are gone');
  const got = onChain ? await slashedLate(w, { held: cheated(4, { 2: LOSS }), before: () => { for (const p of lost) w.db(p).prepare('DELETE FROM slash_entry_bytes WHERE entry = ?').run(idOf(2)); } }) : {};
  return { w, shows, ...got };
}
const bytesFor = (n, score = 900) => ({ entry: encodeEntryContract(entryOf(n)), result: encodePlayerResult(resultOf(n, score)) });
const overBlocks = async (w, n, list = undefined) => { for (let i = 0; i < n && !w.c.mempool.length; i++) { w.c.mine(); await w.passAll(2, list); } };

test('a later closing is built from contract and result alone, which match the first closing\'s hashes; a wrong result is refused', async () => {
  const { w, late } = await secondOffence(), hand = async (bytes) => { const got = await w.run(A[1]).takeEntryBytes(RID, bytes); return [got.status ?? 200, got.why ?? got.kept]; };
  assert.equal(w.c.mempool.length, 0);
  const [status, why] = await hand(bytesFor(2, 700));
  assert.equal(status, 409); assert.match(why, /that result is not the run .* the round's first closing names/);
  assert.match((await hand({ ...bytesFor(2), result: encodePlayerResult(resultOf(1)) })).join(), /^409,that result is not the run/, 'another player\'s');
  assert.match((await hand({ ...bytesFor(2), result: null })).join(), /^409,/);
  assert.match((await hand(bytesFor(3))).join(), /^409,the round's first closing names no entry/);
  assert.match((await hand({ entry: Uint8Array.of(1, 2), result: null })).join(), /^400,/);
  assert.deepEqual([await hand(bytesFor(2)), await hand(bytesFor(2))], [[200, true], [200, false]]);
  await overBlocks(w, 3);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const y = w.closings().find((x) => x.start === late.hex);
  assert.deepEqual([y.pays, y.named, y.closing.missing], [{ [playerOf(2)]: LOSS }, [], []]);
  assert.ok(PANEL.every((p) => w.count(p, 'slash_entry_bytes') === 2), 'every signer has them now');
  const fresh = await secondOffence({ onChain: false });
  assert.equal((await fresh.w.run(A[0]).takeEntryBytes('77'.repeat(32), bytesFor(2))).status, 503, 'a round with no closing here');
});

test('H4: one entry\'s bytes are missing at every signer: after the 30 days nobody is paid, the entry is named and the rest goes to the reserves', async () => {
  const { w, late, said } = await secondOffence();
  assert.match(waits(said), /the losses cannot be read yet: not shown here: the entry/);
  let lacking = 0; while (!w.c.mempool.length && lacking < 12) { w.c.mine(); await w.passAll(2); lacking++; }
  assert.equal(lacking, 6, 'not at the first unanswered question');
  w.c.mine();
  const y = w.closings().find((x) => x.start === late.hex);
  assert.deepEqual([y.closing.missing.map(toHex), y.owes, y.pays, new Set(y.outputs.map((o) => o.pays))], [[idOf(2)], {}, {}, new Set(['reserves'])]);
  assert.ok(w.logs.some((l) => /pays no player: not shown here: the entry/.test(l)));
  // A THIRD BOND, FOR THE SAME OFFENCE, once somebody has handed the bytes in: that closing read no loss, so it settled none
  w.c.skip(w.c.tip + 6); await w.passAll();
  assert.equal((await w.run(A[1]).takeEntryBytes(RID, bytesFor(2))).ok, true);
  const third = bondOf(3, { start: w.c.tip + 1, held: cheated(4, { 2: LOSS }) });
  await slashedTo(w, third);
  await overBlocks(w, 3);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const z = w.closings().find((x) => x.start === third.hex);
  assert.deepEqual([z.closing.offence, z.closing.missing, z.pays], [y.closing.offence, [], { [playerOf(2)]: LOSS }]);
});

test('H5: the round\'s seats still show the entry, or one other signer does: nothing is missing', async () => {
  const signed = (n) => toHex(joinSignedResult(encodePlayerResult(resultOf(n)), schnorr.sign(resultId(resultOf(n)), committee[0].secret)));
  for (const how of ['seat', 'signer']) {
    const { w, shows, late } = await secondOffence({ has: how === 'signer' ? [B[3]] : [] });
    if (how === 'seat') shows.rows = [{ id: idOf(2), entry: toHex(encodeEntryContract(entryOf(2))), results: [signed(2)], reruns: [], finals: [] }];
    await overBlocks(w, 3);
    w.c.mine();
    const y = w.closings().find((x) => x.start === late.hex);
    assert.deepEqual([y.closing.missing, y.pays], [[], { [playerOf(2)]: LOSS }], how);
  }
});

test('H6: a seat holding the bytes refuses the closing that names them missing, shows them, and the closing is rebuilt with them', async () => {
  const has = A[2], away = A[3], { w, late } = await secondOffence({ onChain: false }).then(async (x) => {
    for (const p of [has, away]) x.w.doors.set(p.hex, () => null);
    return { ...x, ...await slashedLate(x.w, { held: cheated(4, { 2: LOSS }), before: () => { for (const p of PANEL) if (p !== has) x.w.db(p).prepare('DELETE FROM slash_entry_bytes WHERE entry = ?').run(idOf(2)); } }) };
  });
  const up = PANEL.filter((p) => p !== has && p !== away), missingAt = (p) => w.db(p).prepare('SELECT outputs FROM slash_escrow_props WHERE start = ? AND signature IS NOT NULL').all(late.hex).map((r) => decodeSlashEscrowOutputs(new Uint8Array(r.outputs)).closing.missing.length);
  await overBlocks(w, 7, up);
  assert.ok(up.every((p) => missingAt(p).join() === '1'), 'those that lack them signed the one that names the entry');
  w.c.mempool.length = 0;
  await w.passAll(2, [has]);
  assert.deepEqual([w.c.mempool.length, missingAt(has)], [0, [0]], 'the seat that has them signs only the one that pays');
  w.doors.delete(has.hex);
  w.c.mine(); await w.passAll(3, [...up, has]);
  assert.equal(w.c.mempool.length, 1);
  w.c.mine();
  const y = w.closings().find((x) => x.start === late.hex);
  assert.deepEqual([y.closing.missing, y.pays], [[], { [playerOf(2)]: LOSS }]);
});

test('no reading of the losses: nobody is paid, the reserves get the rest and the escrow is closed; a record this seat lacks is a wait', async () => {
  const w = world({ lossesOn: async () => ({ ok: false, unreadable: true, why: 'no rule says it' }) });
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  for (let h = CLOSE; h <= BUILT; h++) { w.c.skip(h); await w.passAll(); }
  await w.passAll(); w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.pays, x.named, new Set(x.outputs.map((o) => o.pays))], [{}, [pid(proofOf(1))], new Set(['reserves'])]);
  assert.ok(w.logs.some((l) => /pays no player: no rule says it/.test(l)));
  const v = world({ lossesOn: async () => ({ ok: false, why: 'a result is not shown here' }) });
  await v.hand(A[0], proofOf(1));
  v.c.skip(BUILT);
  assert.match(waits(await v.passAll(2)), /losses cannot be read yet: a result is not shown here/);
  assert.equal(v.c.mempool.length, 0);
});

test('C1, C2: a closing reads what its table counted; after a hold-all, what the round\'s first confirmed table counted, and the runs proven since', async () => {
  const entriesRead = (asked) => asked[0].entries.map((e) => [e.entryId, e.runId, e.finalProven]).sort();
  const run = (n, score = 900) => toHex(runOf(resultOf(n, score)));
  const until = async (w) => { await w.passAll(); for (let h = CLOSE; h <= BUILT; h++) { w.c.skip(h); await w.passAll(); } };
  const one = [], w = world({ bonds: [bondOf(1, { over: { counted: [counted(1), counted(3, 700)].sort((a, b) => compareBytes(a.entryId, b.entryId)), settled: false } })], lossesOn: everyRunLoses(one) });
  await w.hand(A[0], proofOf(1));
  await until(w);
  assert.deepEqual([entriesRead(one), one[0].settled], [[[idOf(1), run(1), true], [idOf(3), run(3, 700), false]].sort(), false], 'a proven run beats no run, a counted run stays');
  // A HOLD-ALL AND AN EARLIER TABLE of the round: v1's fields say what counted
  const all = { holdAll: true, heldSats: ESCROW }, two = [];
  const t = bondOf(1, { at: START + 2, over: { counted: [counted(3, 700)], heldSats: 0n, outputs: [{ value: 700n, script: scriptOfAddress('filer'), pays: 'filer' }, { value: 5_000n, script: scriptOfAddress('done'), pays: 'reserves' }] } });
  const v = world({ bonds: [t, bondOf(2, { over: all })], lossesOn: everyRunLoses(two) });
  await v.hand(A[0], proofOf(1));
  await until(v);
  assert.deepEqual(entriesRead(two), [[idOf(1), run(1), true], [idOf(3), run(3, 700), false]].sort());
  const three = [], z = world({ bonds: [bondOf(1, { over: all })], lossesOn: everyRunLoses(three) });
  await z.hand(A[0], proofOf(1));
  await until(z);
  assert.deepEqual(entriesRead(three), [[idOf(1), run(1), true]], 'no table: only what is proven');
});

test('one payer at a time: an unspent hold of the round, or one whose proof no seat reads, blocks the closing until its return + 6', async () => {
  for (const [name, other, why] of [['of the round', bondOf(2, { spent: false }), /may still be paid out/], ['unread', bondOf(2, { spent: false, known: false }), /cannot read its proof/]]) {
    const w = world({ bonds: [bondOf(1), other] });
    await w.hand(A[0], proofOf(1));
    await w.passAll();
    for (let h = CLOSE; h <= BUILT; h++) { w.c.skip(h); await w.passAll(); }
    w.c.skip(START + 36 + 5);
    assert.match(waits(await w.passAll(2)), why, name);
    assert.equal(w.c.mempool.length, 0, name);
    w.c.skip(START + 36 + 6);
    await w.passAll(2);
    assert.equal(w.c.mempool.length, 1, `${name}: closed at the return + 6`);
  }
  // STARTED AFTER THIS CLOSE: it reads what this closing paid, and blocks nothing
  const later = world({ bonds: [bondOf(1), bondOf(2, { start: CLOSE + 1, spent: false })] });
  await later.hand(A[0], proofOf(1));
  await later.passAll();
  for (let h = CLOSE; h <= BUILT; h++) { later.c.skip(h); await later.passAll(); }
  await later.passAll();
  assert.equal(later.c.mempool.length, 1);
});

test('B7: a closing with no carrier pays nobody yet and stays in the escrow; once a carrier is there the next spend pays its entries', async () => {
  const w = world({ ports: false, federations: NO_ROOM });
  await w.hand(A[0], proofOf(1));
  await w.passAll();
  for (let h = CLOSE; h <= BUILT; h++) { w.c.skip(h); await w.passAll(); }
  await w.passAll();
  assert.equal(w.c.mempool.length, 1, 'closed all the same');
  w.c.mine();
  assert.deepEqual([w.closings()[0].pays, w.closings()[0].outputs.map((o) => o.pays)], [{ [playerOf(1)]: LOSS }, ['escrow']]);
  const said = await w.passAll(2);
  assert.equal(w.c.mempool.length, 0, `no second closing: ${waits(said)}`);
  w.live.ports = true;
  await w.passAll();
  w.c.skip(BUILT + 7);
  await w.passAll(2); w.c.mine();
  const next = w.closings()[1];
  assert.deepEqual([next.closing, next.locktime, next.outputs.map((o) => o.pays)], [null, 0, ['player_carrier', 'escrow']]);
  assert.ok(next.outputs[0].value * 1000n >= LOSS, 'the loss the closing named');
});

test('an escrow of version 1 gets a version 1 spend whatever a proposal names, and a proposal with no proof ids is signed as before', async () => {
  const holders = HOLDERS.map(([p]) => p), entry = { entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS };
  const w = world({ bonds: [bondOf(1, { bare: true, version: 1, over: { entries: [entry] } })], holders });
  await w.passAll();
  w.c.skip(BUILT + 1);
  const b = w.bonds[0], own = (r) => r.why.match(/own outputs at \d+ are ([0-9a-f]{16})/)[1];
  const plainId = own(await askHolder(w, holders[1], null)), namedId = own(await askHolder(w, holders[1], [pid(proofOf(1))]));
  assert.equal(namedId, plainId, 'the same version 1 bytes');
  await w.run(holders[0]).pass();
  assert.equal(w.c.mempool.length, 1, 'an older seat\'s request has no `proofs`: it got its signatures');
  w.c.mine();
  const [x] = w.closings();
  assert.deepEqual([x.version, x.closing, x.locktime], [undefined, undefined, 0]);
  assert.equal(b.table.version, undefined);
});

test('a dishonest signer that serves bytes of version 2, or no bytes at all, for an escrow of version 1 stops no seat', async () => {
  const entry = { entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }, b = bondOf(1, { version: 1, over: { entries: [entry] } });
  const lie = { version: 2, tableId: fromHex(b.tableId), loadHeight: 412, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 900_000n, script: scriptOfAddress('thief'), pays: 'reserves' }], closing: NO_ENTRY };
  for (const outputs of [toHex(encodeSlashEscrowOutputs(lie)), 'ff00', 'zz', null]) {
    const w = world({ bonds: [b] });
    let served = 0;
    w.doors.set(A[0].hex, (u) => { if (u.pathname !== '/slash-release') return undefined; served++; return { escrow: { tableId: b.tableId, proposals: [{ escrow: `${b.spendTxid}:2`, path: 'release', outputsId: 'ab'.repeat(32), loadHeight: 412, outputs, own: null, signatures: [] }] } }; });
    w.c.skip(414);
    const honest = PANEL.filter((p) => p !== A[0]), away = B[0];
    await w.passAll(3, honest.filter((p) => p !== away));
    assert.ok(served > 0, 'the lie was read');
    assert.equal(w.c.mempool.length, 1, `the honest spend goes out beside ${String(outputs).slice(0, 8)}`);
    w.c.mine();
    await w.passAll(1, honest);                   // the seat that was away has no proposal of its own, and asks the liar first
    assert.equal(w.closings()[0].version, undefined);
    assert.ok(honest.every((p) => w.db(p).prepare('SELECT 1 FROM slash_escrow_chain').get()), 'and every honest seat reads it on the chain');
  }
});

test('one proof read by its id: the same bytes just before the close and just after it, and one that came at the close is shown by no id until the close + 6 (kanban #7728)', async () => {
  const w = world({ seats: [A[0]] }), byId = (n) => w.run(A[0]).entryProofsOf(RID, pid(proofOf(n)));
  const shown = (n, inTime) => ({ round: RID, id: pid(proofOf(n)), inTime, bytes: toHex(proofOf(n)) });
  w.c.skip(CLOSE - 1);
  w.late(A[0], 1, CLOSE - 1);
  assert.deepEqual(await byId(1), shown(1, true), 'before the close');
  assert.equal(await byId(2), null, 'none held');
  w.c.skip(CLOSE);
  w.late(A[0], 2, CLOSE);
  assert.deepEqual(await byId(1), shown(1, true), 'just after the close');
  assert.equal(await byId(2), null);
  w.c.skip(BUILT - 1);
  assert.equal(await byId(2), null);
  w.c.skip(BUILT);
  assert.deepEqual(await byId(2), shown(2, false), 'from the close + 6, and not as held at the close');
  w.db(A[0]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run('ee'.repeat(32), pid(proofOf(3)), proofOf(3), CLOSE - 1);
  assert.equal(await byId(3), null, 'held under another round only');
});

test('the door: a proof that does not stand is refused, one of another round finds no escrow, and an honest seat hands in its own unasked', async () => {
  const w = world({ own: (p) => (p === A[2] ? [proofOf(4)] : []) });
  const short = encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry: encodeEntryContract(entryOf(1)), result: encodePlayerResult(resultOf(1)), finals: finalsOf(1, 900, committee.slice(0, 4)) });
  assert.deepEqual([(await w.hand(A[0], short)).status, (await w.hand(A[0], Uint8Array.of(9, 9))).status], [409, 409]);
  assert.equal((await w.run(A[0]).takeEntryProof('77'.repeat(32), proofOf(1))).status, 503);
  assert.deepEqual(await w.has(A[0]), []);
  await w.passAll();
  for (const p of PANEL) assert.deepEqual(await w.has(p), [pid(proofOf(4))], 'every signer has it');
  const posts = () => w.asked.filter((x) => x === 'POST /slash-entry-proofs').length, had = posts();
  w.c.skip(416); await w.passAll();
  assert.equal(posts() - had <= 7 * 7, true); const then = posts();
  w.c.skip(418); await w.passAll();
  assert.equal(posts(), then, 'each proof once to each signer');
});

test('no answer of the door grows with the round\'s proofs: 256 entries by both kinds are a list of ids, and one id its bytes', async () => {
  const one = encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry: encodeEntryContract(entryOf(1)), result: encodePlayerResult(resultOf(1)), finals: finalsOf(1, 900, committee) });
  const all = encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry: encodeEntryContract(entryOf(1)), certificate: setCertificate(range(256)) }), w = world({ seats: [A[0]] }), id = (i) => `${i}`.padStart(64, '0');
  const put = (from, to) => { for (let i = from; i < to; i++) w.db(A[0]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, 400, 0)').run(RID, id(i), i % 2 ? one : all); };
  const size = async (...x) => JSON.stringify(await w.run(A[0]).entryProofsOf(RID, ...x)).length;
  put(0, 512);
  const list = await size(), bytes = await size(id(0));
  console.log(`  the list of 512 proofs: ${list} bytes; the largest proof by its id: ${bytes}`);
  assert.ok(list < 100 * 512 && bytes < 20_000);
  assert.equal(await w.run(A[0]).entryProofsOf(RID, 'ab'.repeat(32)), null);
  put(512, PROOF_IDS_READ + 200);
  assert.equal((await w.run(A[0]).entryProofsOf(RID)).proofs.length, PROOF_IDS_READ);
});

test('what a seat\'s own rows prove: a run with FINALs, one a signer, and the certificate where it names the entry', () => {
  const entry = (n) => toHex(encodeEntryContract(entryOf(n)));
  const signed = (n, score) => { const r = resultOf(n, score); return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), committee[0].secret))); };
  const rows = [{ id: idOf(1), entry: entry(1), results: [signed(1, 900), 'zz'], reruns: [], finals: [...finalsOf(1), finalsOf(1)[0]].map(toHex) },
    { id: idOf(2), entry: entry(2), results: [], reruns: [], finals: finalsOf(2).map(toHex) }];
  const cert = { entries: [idOf(2)], bytes: setCertificate([1, 2]) };
  const got = entryProofsOf(rows, cert).map(decodeSlashEntryProof);
  assert.deepEqual(got.map((p) => [toHex(p.entryId), p.kind]), [[idOf(1), PROVEN_BY_FINALS], [idOf(2), PROVEN_BY_LOCK_SET]], 'FINALs on a run no result shows prove nothing');
  assert.equal(got[0].finals.length, 5);
  // THE CLOSING'S ENTRIES: shown by the rows or by a proof, a missing one is named
  const ask = (n, score) => ({ entryId: idOf(n), runId: score ? toHex(runOf(resultOf(n, score))) : null, finalProven: false });
  const read = (entries, shown = []) => entriesAsRead({ entries, rows, shown, contract, rid: ROUND });
  const ok = read([ask(1, 900), ask(2)]);
  assert.deepEqual(ok.entries.map((e) => [e.entryId, e.outcome, e.score, e.runId && 1]), [[idOf(1), 'DELIVERED', 900, 1], [idOf(2), undefined, undefined, null]]);
  assert.deepEqual([ok.bytes.map((b) => [toHex(b.entryId), b.result && toHex(b.result)]), ok.contracts.length], [[[idOf(1), toHex(encodePlayerResult(resultOf(1)))], [idOf(2), null]], 2]);
  assert.match(read([ask(3)]).why, /not shown here: the entry/);
  assert.match(read([ask(2, 900)]).why, /not shown here: the result of the run/);
  assert.deepEqual(read([ask(1, 900), ask(2, 900), ask(3)]).missing, [idOf(2), idOf(3)], 'every one it lacks');
  assert.equal(read([ask(2, 900), ask(3, 900)], [2, 3].map((n) => decodeSlashEntryProof(proofOf(n)))).ok, true);
  assert.match(read([{ ...ask(1), runId: toHex(runOf(resultOf(2))) }], [decodeSlashEntryProof(proofOf(2))]).why, /not shown here/, 'another player\'s run');
});

test('GET and POST /slash-entry-proofs at a running seat: a round with no escrow says so, a bad round or body is 400, and /slash-proofs stays', async () => {
  const scan = { standing: () => [], scannedTo: () => 0, planAt: async () => ({ deadKeys: [] }), reshareList: async () => null, generationOf: () => 0, keepHashes: 6, pass: async () => {}, readDead: async () => {}, status: () => ({}), thresholdOf: () => 1, totalOf: () => 1, recordProofs: async () => [] };
  const censusKey = { scan, network: 'regtest', networkId: NETWORK_ID_REGTEST, firstHeight: 1, foundingWindow: 10, censusConfirmations: 6, tipHeight: async () => 1100, blockHashAt: async () => b32(1), rawTxAt: async () => null, censusEntriesAt: async () => null, censusEvidenceAt: async () => ({ ok: false, why: 'not read' }), everyMs: 1e9 };
  const d = await serve(openStore(':memory:'), { plugins: [], port: 0, censusKey });
  try {
    const ask = async (path, body) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}`, body === undefined ? {} : { method: 'POST', body }); return [r.status, await r.text()]; };
    const door = `/slash-entry-proofs?round=${RID}`;
    assert.deepEqual(await ask(door), [200, JSON.stringify({ round: RID, closed: false, proofs: [] })]);
    assert.equal((await ask('/slash-entry-proofs?round=zz'))[0], 400);
    assert.deepEqual([(await ask(`${door}&id=zz`))[0], (await ask(`${door}&id=`))[0], (await ask(`${door}&id=${'ab'.repeat(32)}`))[0]], [400, 400, 404]);
    assert.match((await ask(door, JSON.stringify({ proof: toHex(proofOf(1)) }))).join(), /^503,this seat reads no escrow/);
    assert.deepEqual([await ask(`${door}&entry=${idOf(1)}`), (await ask(`${door}&entry=zz`))[0]], [[200, JSON.stringify({ round: RID, entry: idOf(1), bytes: [] })], 400]);
    assert.match((await ask(door, JSON.stringify({ entry: toHex(encodeEntryContract(entryOf(1))), result: toHex(encodePlayerResult(resultOf(1))) }))).join(), /^503,this seat reads no first closing/);
    for (const body of ['not json', '{}', '{"proof":"zz"}', '{"entry":"zz"}']) assert.equal((await ask(door, body))[0], 400, body);
    assert.notDeepEqual(await ask('/slash-proofs'), await ask('/no-such-door'), 'the older door still answers');
  } finally { await d.close(); }
});

const BITCOIND = process.env.ARENA_REGTEST_BITCOIND;
test('A bitcoind (regtest) takes no closing before the block whose median time is the close, and takes it there', { skip: BITCOIND ? false : 'ARENA_REGTEST_BITCOIND names no bitcoind' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'held-regtest-')), port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => done(p)); }); });
  const node = spawn(BITCOIND, ['-regtest', `-datadir=${dir}`, `-rpcport=${port}`, '-rpcuser=t', '-rpcpassword=t', '-listen=0', '-connect=0', '-server=1', '-disablewallet=1', '-printtoconsole=0', '-txindex=0', `-mocktime=${T0}`], { stdio: 'ignore' });
  t.after(async () => { const gone = new Promise((r) => { node.once('exit', r); }); node.kill('SIGTERM'); await gone; rmSync(dir, { recursive: true, force: true }); });
  const rpc = async (method, ...params) => {
    const r = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from('t:t').toString('base64')}` }, body: JSON.stringify({ id: 1, method, params }) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
  };
  for (let i = 0; i < 200; i++) { try { await rpc('getblockcount'); break; } catch { await new Promise((r) => { setTimeout(r, 100); }); } }
  // THE ESCROW IS A COINBASE'S OWN OUTPUT, matured; its table and its closing are the seats' own bytes
  const medianOf = async (h) => (await rpc('getblockheader', await rpc('getblockhash', h))).mediantime;
  const mine = async (n, desc) => rpc('generatetodescriptor', n, desc);
  const raw = async (hex) => `raw(${hex})#${(await rpc('getdescriptorinfo', `raw(${hex})`)).checksum}`;
  const start = 1, [block] = await mine(1, await raw(toHex(escrowPanels.script)));
  await mine(100, await raw('51'));
  const coin = (await rpc('getblock', block, 2)).tx[0], value = BigInt(Math.round(coin.vout[0].value * 1e8));
  const table = { ...bondOf(1).table, outputs: [{ value, script: escrowPanels.script, pays: 'escrow' }], heldSats: value };
  const closeSec = await medianOf(start) + SLASH_CLOSE_SEC;
  const spendWith = (lockTime) => {
    const x = slashEscrowSpend({ path: 'release', escrow: { txid: fromHex(coin.txid).reverse(), vout: 0, value }, output: escrowPanels, table, tableId: slashPayoutTableId(table), loadHeight: 1, carriers: PANEL.slice(0, 4).map((p) => ({ key: p.hex, federation: fedA, script: scriptOfAddress(p.hex), bondSats: 10n ** 12n })),
      playersFederation: fedA, federations: ROOMY.map((f) => ({ ...f, exposureCapSats: '90000000000' })), rate: 2n, panels, fallbackBlocks: clocks.fallbackBlocks,
      closing: { ...NO_ENTRY, entries: [{ entryId: entryId(entryOf(1)), playerPubkey: b32(0xa1), lossMsat: LOSS }] }, lockTime });
    assert.ok(x.ok, x.why);
    const signatures = new Map([...A.slice(0, 3), ...B.slice(0, 3)].map((p) => [p.hex, schnorr.sign(x.digest, p.secret)]));
    return toHex(serializeSpend({ ...x.spend.tx, witnesses: [escrowWitness({ escrow: escrowPanels, path: 'release', ...panels, signatures })] }));
  };
  const hex = spendWith(closeSec - 1), free = spendWith(0), empty = await raw('51');
  const verdict = async (h) => (await rpc('testmempoolaccept', [h]))[0];
  assert.equal((await verdict(free)).allowed, true, 'the same spend with no lock time would go out now: only the lock time holds it');
  assert.equal((await verdict(hex))['reject-reason'], 'non-final', 'on the day of the start');
  const off = `${hex.slice(0, -8)}00000000`;       // its lock time taken off, under the same signatures
  assert.match((await verdict(off))['reject-reason'], /Schnorr/);
  await assert.rejects(rpc('generateblock', empty, [off]), /Schnorr/);
  // THE MEDIAN TIME ONE SECOND BEFORE THE CLOSE: no mempool takes it, no block may carry it
  await rpc('setmocktime', closeSec - 1);
  await mine(6, empty);
  assert.equal(await medianOf(await rpc('getblockcount')), closeSec - 1);
  assert.equal((await verdict(hex))['reject-reason'], 'non-final');
  await assert.rejects(rpc('generateblock', empty, [hex]), /bad-txns-nonfinal/);
  await rpc('setmocktime', closeSec);
  await mine(6, empty);
  assert.equal(await medianOf(await rpc('getblockcount')), closeSec, 'the close');
  const mined = await rpc('generateblock', empty, [hex]);
  assert.equal((await rpc('getblock', mined.hash)).tx.length, 2, 'the next block carries it');
});

// ---- A SEAT THAT DOES NOT HOST THE ROUND'S GAME (kanban #7760): whether a lock certificate proves an entry there turns on the game's kind, which its manifest says ----
const HEADS = testHeadToHeadGame({ name: 'held-run-heads', core: [...ROCK_PAPER_SCISSORS.cores][0][1], requiredProtocolVersion: 40, roundFacts: { sharedWorld: [], seatsPerTable: 2 } });
const HEADS_ID = toHex(HEADS.gameId);
const SOLO = testGame({ name: 'held-run-solo', cores: ROCK_PAPER_SCISSORS.cores, runTicksMax: 100 });
const certificateProof = (n = 1) => encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry: encodeEntryContract(entryOf(n)), certificate: setCertificate([1, 2]) });
/** A served seat and a peer that hands the packages in `served`; `fetched`: each package asked for. `rules`: what the daemon gives the escrow desk, over that seat's own judge. */
async function seatFor(served, { hosted = [] } = {}) {
  for (const g of [HEADS, SOLO]) releaseManifest(toHex(g.gameId));
  const fetched = [], asks = [];
  const peer = httpServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/plugin') { res.writeHead(404); return res.end(); }
    fetched.push(url.searchParams.get('game'));
    const g = served.get(url.searchParams.get('game'));
    if (!g) { res.writeHead(404); return res.end(); }
    return res.end(JSON.stringify(packageOf(g)));
  });
  await new Promise((r) => { peer.listen(0, '127.0.0.1', r); });
  const d = await serve(openStore(':memory:'), { plugins: hosted, port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'arena-held-run-kind-')), peers: [`http://127.0.0.1:${peer.address().port}`] });
  const real = roundRulesOf(d.judge.proofBytes, () => committee.map((x) => x.key));
  const rules = (c, rid) => { const r = real(c, rid); return { ...r, ask: () => { asks.push(rid); return r.ask(); } }; };
  const close = async () => { await d.close(); await new Promise((r) => { peer.close(r); }); releaseManifest(HEADS_ID); };
  return { rules, ready: d.judge.proofBytes.ready, fetched, asks, close };
}
const seriesOf = (roundIndex) => ({ ...contract, gameId: HEADS.gameId, seriesId: b32(7), roundIndex });

for (const [name, of] of [['the first round of a series', seriesOf(0)], ['a later round of a series', seriesOf(1)], ['a round of no series', { ...contract, gameId: HEADS.gameId }]]) {
  test(`a seat without the two-player game keeps a true certificate of ${name}`, async () => {
    const seat = await seatFor(new Map([[HEADS_ID, HEADS]]));
    try {
      const w = world({ of, rules: seat.rules, ready: seat.ready }), cert = certificateProof();
      const got = await w.hand(A[0], cert);
      assert.deepEqual([got.ok, got.kept], [true, true], got.why);
      assert.deepEqual(await w.has(A[0]), [pid(cert)]);
      assert.equal(seat.fetched.length, 1, 'the package is fetched once');
    } finally { await seat.close(); }
  });
}

test('a seat without the two-player game takes a certificate from the signer that held it at the close', async () => {
  const seat = await seatFor(new Map([[HEADS_ID, HEADS]]));
  try {
    const w = world({ of: seriesOf(0), rules: seat.rules, ready: seat.ready }), cert = certificateProof();
    w.db(A[0]).prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, 0)').run(RID, pid(cert), cert, CLOSE - 1);
    for (const p of PANEL) w.doors.set(p.hex, (u, body, method) => (method === 'POST' && u.pathname === '/slash-entry-proofs' ? null : undefined));   // no other seat hears of it before the close
    w.c.skip(CLOSE - 1);
    await w.passAll();
    assert.deepEqual([w.kept(B[0]), seat.fetched.length], [[], 0]);
    w.doors.clear();
    w.c.skip(CLOSE + 1);
    await w.passAll(2);
    for (const p of PANEL) assert.deepEqual(w.kept(p), [pid(cert)], 'every signer has it');
    assert.equal(seat.fetched.length, 1, 'many signers\' doors, one fetch');
  } finally { await seat.close(); }
});

test('while no seat serves the manifest a certificate is not refused but not said yet, a run by FINALs waits for nothing, and it is kept once the manifest is served', async (t) => {
  const served = new Map(), seat = await seatFor(served);
  try {
    let own = [];
    const w = world({ of: seriesOf(0), rules: seat.rules, ready: seat.ready, own: () => own }), cert = certificateProof();
    const finals = await w.hand(A[0], proofOf(2));
    assert.deepEqual([finals.ok, finals.kept, seat.asks.length, seat.fetched.length], [true, true, 0, 0], finals.why);
    const early = await w.hand(A[0], cert);
    assert.equal(early.status, 503, early.why);
    assert.match(early.why, /manifest/);
    assert.deepEqual(await w.has(A[0]), [pid(proofOf(2))]);
    // many posts, and many proofs of the seats' own round stores: one fetch a minute, not one each
    const more = await Promise.all([1, 2, 1, 2].map((n) => w.hand(A[1], certificateProof(n))));
    assert.deepEqual(more.map((x) => x.status), [503, 503, 503, 503]);
    own = [certificateProof(1), certificateProof(2)];
    await w.passAll(2);
    assert.ok(seat.asks.length > 8, `asked ${seat.asks.length} times`);
    assert.equal(seat.fetched.length, 1);
    own = [];
    served.set(HEADS_ID, HEADS);
    const now = Date.now.bind(Date);
    t.mock.method(Date, 'now', () => now() + 61000);                 // past the minute a miss is kept
    const later = await w.hand(A[0], cert);
    assert.deepEqual([later.ok, later.kept], [true, true], later.why);
    assert.deepEqual(await w.has(A[0]), [pid(cert), pid(proofOf(2))].sort());
    assert.equal(seat.fetched.length, 2);
  } finally { await seat.close(); }
});

test('a certificate in a single-player round is refused at a seat without the game', async () => {
  const seat = await seatFor(new Map([[toHex(SOLO.gameId), SOLO]]));
  try {
    const w = world({ of: { ...contract, gameId: SOLO.gameId }, rules: seat.rules, ready: seat.ready });
    for (const got of [await w.hand(A[0], certificateProof()), await w.hand(A[0], certificateProof())]) assert.deepEqual([got.status, got.why], [409, 'that round certifies no lock set']);
    assert.deepEqual(await w.has(A[0]), []);
    assert.equal(seat.fetched.length, 1);
  } finally { await seat.close(); }
});

test('a seat that hosts the two-player game asks nobody for its kind', async () => {
  const seat = await seatFor(new Map(), { hosted: [ROCK_PAPER_SCISSORS] });
  try {
    const w = world({ of: { ...contract, gameId: gameIdOf(ROCK_PAPER_SCISSORS.manifest) }, rules: seat.rules, ready: seat.ready });
    const got = await w.hand(A[0], certificateProof());
    assert.deepEqual([got.ok, got.kept, seat.asks.length, seat.fetched.length], [true, true, 0, 0], got.why);
  } finally { await seat.close(); }
});
