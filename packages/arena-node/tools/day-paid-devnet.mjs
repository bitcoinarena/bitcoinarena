#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID ORANGE PILL RUN DAY ROUND, PLAYED HEADLESS ON A DEVNET (kanban #3899, #5125; protocol 43). Regtest only. Each player does what the
// page does for a paid day round: a Lightning deposit into its own wallet (the page's wasm lock client in Node), the claim key the seats
// attest, the stake and fee locks in one transaction built to expire at the round's ONE height (census height + stake_expiry_blocks,
// lock-expiry.js dayLockExpiryHeight), the handout, attempt 0 as the paid entry (session key + round key consent), the run in real time from
// its join tick; then the day's end, every entry's signed result, the final board, the settlement and what each player collects:
//   3+ players   the pot split by the day's ranking (day-pot.js), each winner's payout collected into its wallet
//   2 players    a void day (fewer than 3): every entry refunded by the committee, each stake taken back into its wallet
//   51+ players  the settlement in batches of at most 50 inputs (rule 7, #5221), one payout per batch collected
//
//   DEVNET_DIR=<dir> DEVNET_BASE_PORT=<base> LND_BIN=<dir with lncli> WASM_PKG=<dir with blwp_lock_client.js> GATEWAY=<devnet gateway url> \
//   NODE_EXTRA_CA_CERTS=<devnet ca.pem, when the guardians are named at wss fronts> \
//     node tools/day-paid-devnet.mjs <round id> [--players n] [--attempts n] [--out file]
// The round: `devnet.mjs` runner's POST /open-day?game=orange-pill-run&paid=1 (a paid day round of the newest version that stakes).
// One JSON line per step. The players' keys go to --out as they are made (a run that stops can still refund its locks).
import { readFileSync, copyFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { devnetPorts } from './devnet-plan.mjs';
import { entrySplit, lockEntry } from './entry-locks.mjs';
import { feldmanGroup } from '../src/curve.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';
import { attestedClaimKey } from '../../arena-client/src/join.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { settlementOf, forfeitOf } from '../../arena-client/src/page-lock.js';
import { decodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { feeLockPays } from '../../arena-protocol/src/lock-settlement.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { dayLockExpiryHeight } from '../../arena-protocol/src/lock-expiry.js';
import { dayRoundOf, ticksGone } from '../../arena-protocol/src/day-round.js';
import { coreCandles } from '../../arena-protocol/src/day-level.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { cutSignedResults, splitSignedResult, decodePlayerResult, resultId } from '../../arena-protocol/src/result.js';
import { entryProofDigest, dayEntryPlayerDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { copiedRunApplies, copiedRunRuleHashFor } from '../../arena-protocol/src/copied-run.js';
import { sharedWorldOf } from '../../arena-protocol/src/known-game.js';
import { holdManifest } from '../../arena-protocol/src/game-registry.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import * as sim from '../../orange-pill-run/src/sim/index.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';

const env = process.env;
const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const RID = args.find((a) => /^[0-9a-f]{64}$/.test(a));
const P = Number(opt('--players', 3)), A = Math.max(1, Number(opt('--attempts', 1))), OUT = opt('--out', null);
for (const k of ['DEVNET_DIR', 'LND_BIN', 'WASM_PKG', 'GATEWAY']) if (!env[k]) { console.error(`${k} is needed`); process.exit(2); }
if (!RID) { console.error('day-paid-devnet.mjs <round id> [--players n] [--attempts n] [--out file]'); process.exit(2); }
const PLAN = devnetPorts(Number(env.DEVNET_BASE_PORT || 24000));
const NODES = PLAN.nodes.map((p) => `http://127.0.0.1:${p}`);
const D = env.DEVNET_DIR;
const say = (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o }, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => new Uint8Array(randomBytes(n));
const z32 = new Uint8Array(32);
const keep = (o) => { if (OUT) appendFileSync(OUT, JSON.stringify(o) + '\n'); };
const lncli = (x, ...a) => { const r = spawnSync(join(env.LND_BIN, 'lncli'), [`--lnddir=${D}/lnd-${x}`, `--rpcserver=127.0.0.1:${PLAN.lnd[x].rpc}`, '--network=regtest', ...a], { encoding: 'utf8', timeout: 120000 });
  try { return JSON.parse(r.stdout); } catch { return { raw: String(r.stdout || r.stderr).slice(-200) }; } };
/** A BOLT11 paid by a devnet lnd that is not its payee. */
function payInvoice(invoice) {
  const dest = lncli('c', 'decodepayreq', invoice).destination;
  for (let i = 0; i < 3; i++) for (const from of ['b', 'a', 'c']) {
    if (lncli(from, 'getinfo').identity_pubkey === dest) continue;
    const r = lncli(from, 'payinvoice', '--force', '--timeout=60s', '--json', invoice);
    if (r.status === 'SUCCEEDED') return { from, status: r.status };
  }
  return { status: 'FAILED' };
}
const sayAt = (node, message) => new Promise((ok, no) => {
  const ws = new WebSocket(`${node.replace(/^http/, 'ws')}/play`);
  const t = setTimeout(() => { try { ws.close(); } catch { /* closed */ } no(new Error('no answer in 20 s')); }, 20000);
  ws.on('open', () => ws.send(message));
  ws.on('message', (m, bin) => { clearTimeout(t); ok(bin ? new Uint8Array(m) : m.toString()); ws.close(); });
  ws.on('error', (e) => { clearTimeout(t); no(e); });
});
const evenPlayer = () => { let k; do { k = secp256k1.utils.randomSecretKey(); } while (secp256k1.getPublicKey(k, true)[0] !== 0x02); return { secret: k, pubkey: schnorr.getPublicKey(k) }; };
const scalar = () => { for (;;) { const s = rand(32); const v = scalarFrom32(s); if (v > 0n && v < FIELD) return s; } };

// ---- THE ROUND, ITS GAME, ITS DAY, ITS ONE LOCK HEIGHT ----
const copies = await Promise.all(NODES.map(async (n) => { try { const x = await fetch(`${n}/round?id=${RID}`); return x.ok ? toHex(new Uint8Array(await x.arrayBuffer())) : `HTTP ${x.status}`; } catch (e) { return `down ${e.message}`; } }));
if (new Set(copies).size !== 1 || !/^[0-9a-f]+$/.test(copies[0])) throw new Error(`the seats do not all hold round ${RID.slice(0, 16)}: ${copies.map((h) => h.slice(0, 12)).join(' ')}`);
const c = decodeRoundContract(fromHex(copies[0]));
const rid = roundId(c);
const manifest = decodeManifest(new Uint8Array(await (await fetch(`${NODES[0]}/game-manifest?round=${RID}`)).arrayBuffer()));
holdManifest(manifest);
const dr = dayRoundOf(c, manifest);
if (!dr || !dr.ok) throw new Error(`round ${RID.slice(0, 16)} is not a day round: ${dr ? dr.why : 'no answer'}`);
const d = dr.day, H = dayLockExpiryHeight(c), needed = receiptsNeeded(c.gameVerifySlots);
const ruleOf = copiedRunApplies(c, sharedWorldOf(c.gameId)) ? { copiedRunRule: copiedRunRuleHashFor(c) } : {};
const iso = (ms) => new Date(Number(ms)).toISOString();
say({ step: 'round', id: RID, version: manifest.version, protocol: c.protocolVersion, stakeMsat: c.stakeMsat, censusHeight: c.censusHeight, stakeExpiryBlocks: c.stakeExpiryBlocks,
  lockHeight: H, start: iso(d.startMs), entryOpen: iso(d.entryOpenMs), entryClose: iso(d.entryCloseMs), end: iso(d.endMs), runTicks: d.runTicks, attempts: d.attempts, players: P });
if (!(c.stakeMsat > 0n) || H === null) throw new Error('that round stakes nothing: not a paid day round');
const untilMs = async (ms, what) => { const w = Number(ms) - Date.now(); if (w > 0) { if (what) say({ step: `waiting for ${what}`, seconds: Math.round(w / 1000) }); await wait(w); } };

// ---- THE LOCK CLIENT (the page's wasm), ONE WALLET PER PLAYER ----
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
if (!globalThis.WebSocket) globalThis.WebSocket = WebSocket;
const esm = join(tmpdir(), `blwp-lock-client-day-${process.pid}.mjs`);
copyFileSync(`${env.WASM_PKG}/blwp_lock_client.js`, esm);
const wasmMod = await import(esm);
await wasmMod.default({ module_or_path: readFileSync(`${env.WASM_PKG}/blwp_lock_client_bg.wasm`) });
const { LockClient } = wasmMod;
const invite = readFileSync(join(D, 'invite-code'), 'utf8').replace(/["\s]/g, '');
if (String(LockClient.federationIdOf(invite)).toLowerCase() !== toHex(c.federationId)) throw new Error('the devnet invite is not the round\'s federation');
const split = await entrySplit({ c, roundHex: RID, nodes: NODES });

// ---- ONE PLAYER'S PAID JOIN: deposit, claim key, locks at the round's height, handout, attempt 0 ----
async function paidJoin(p) {
  const t0 = Date.now();
  const held = new Map();
  const lc = await LockClient.join(invite, LockClient.federationIdOf(invite), toHex(rand(32)), { entries: () => JSON.stringify([...held]), put: (k, v) => held.set(k, v), remove: (k) => held.delete(k) });
  const rule = JSON.parse(await lc.feeRule());
  const gate = feeLockPays({ contract: c, fees: { ppm: BigInt(rule.fee_ppm), baseMsat: BigInt(rule.fee_base_msat) } });
  const rcv = JSON.parse(await lc.receive(String(split.netMsat + split.feeMsat + split.donationMsat + 300000n), env.GATEWAY));
  const paid = payInvoice(rcv.invoice);
  await lc.awaitReceive(rcv.operation);
  const funded = BigInt(await lc.balanceMsat());
  let att;
  for (const until = Date.now() + 120000; ;) {
    att = await attestedClaimKey({ round: { ...c, id: rid }, signerNodes: c.nodes, nodes: NODES, curve: pageCurve });
    if (att.ok || Date.now() >= until) break;
    await wait(5000);
  }
  if (!att.ok) throw new Error(`player ${p}: claim key: ${att.why}`);
  const me = evenPlayer();
  keep({ round: RID, player: p, secret: toHex(me.secret), pubkey: toHex(me.pubkey) });
  const s = { p: scalar() };
  s.point = feldmanGroup.pointFromScalar(scalarFrom32(s.p) % FIELD);
  // THE DELTA IS WHAT IS LEFT TO THE ROUND'S HEIGHT FROM THE FEDERATION'S COUNT (ruling 15371 point 1), read just before the lock
  const count = Number(JSON.parse(await lc.lockStatus('00'.repeat(32), 0)).block_count);
  const delta = H - count;
  if (!(delta > 144)) throw new Error(`player ${p}: the round's locks end at ${H}, the federation is at ${count}: too close, nothing locked`);
  const locks = await lockEntry({ lc, c, split, stakePoint: s.point, player: me.pubkey, claimPk: att.claimPk, gate, rand, expiry: delta });
  const lk = locks.stake;
  keep({ round: RID, player: p, stake: `${toHex(lk.outpoint.txid)}:${lk.outpoint.outIdx}`, fee: locks.fee ? `${toHex(locks.fee.outpoint.txid)}:${locks.fee.outpoint.outIdx}` : null });
  const e = rand(32);
  const dealt = await dealHandout({ preimage: s.p, signerNodes: c.nodes, roundId: rid, playerPubkey: me.pubkey, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed, curve: feldmanGroup });
  const session = ed25519.utils.randomSecretKey();
  const join = ticksGone(d.startMs, BigInt(Date.now())) + 120;
  const entry = { roundId: rid, playerPubkey: me.pubkey, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(s.p), stakeMsat: c.stakeMsat,
    feeMsat: split.feeMsat, donationMsat: split.donationMsat, joinTick: join, worldSecret: z32, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    ...locks.entryFields, claimKeyAttestationRef: att.ref, attempt: 0, ...ruleOf };
  const eid = entryId(entry);
  const proof = toHex(ed25519.sign(entryProofDigest(eid), session)) + toHex(schnorr.sign(dayEntryPlayerDigest(eid), me.secret));
  const seats = await Promise.all(NODES.map(async (n) => {
    const h = await fetch(`${n}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) });
    const en = await fetch(`${n}/entry`, { method: 'POST', body: encodeEntryContract(entry), headers: { [ENTRY_PROOF_HEADER]: proof } });
    const enWhy = (await en.text()).trim().slice(0, 160);
    let l;
    for (const until = Date.now() + 45000; ;) {
      if (locks.fee) await fetch(`${n}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(locks.fee.fields)) });
      l = await fetch(`${n}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(lk.fields)) });
      if (l.status !== 409 || Date.now() >= until) break;
      if (!/holds no lock/.test(await l.clone().text())) break;
      await wait(3000);
    }
    return { handout: h.status, entry: en.status, ...(en.status >= 300 ? { entryWhy: enWhy } : {}), lock: l.status, ...(l.status >= 300 ? { lockWhy: (await l.text()).slice(0, 160) } : {}) };
  }));
  const took = seats.filter((x) => x.entry < 300 && x.lock < 300).length;
  say({ step: 'paid join', player: p, deposit: paid.status, fundedMsat: funded, lockedAt: `${toHex(lk.outpoint.txid).slice(0, 16)}:${lk.outpoint.outIdx}`,
    count, delta, expiration: lk.fields.expiration, atRoundHeight: Number(lk.fields.expiration) === H, fee: !!locks.fee, entry: toHex(eid).slice(0, 16), seatsTook: took,
    refused: seats.filter((x) => x.entry >= 300 || x.lock >= 300).slice(0, 2), ms: Date.now() - t0 });
  return { p, me, lc, locks, eid: toHex(eid), session, entry, join, took };
}

// ---- THE LEVEL AND ONE RUN (as devnet.mjs play-day) ----
await untilMs(d.entryOpenMs + 2000n, 'entry_open');
let board0 = null;
for (let n = 0; !(board0 && board0.level) && n < 120; n++) { try { board0 = await (await fetch(`${NODES[0]}/day-board?round=${RID}`)).json(); } catch { board0 = null; } if (!(board0 && board0.level)) await wait(5000); }
if (!(board0 && board0.level)) throw new Error('node 1 holds no attested level for the day round');
const candles = coreCandles(board0.level.candles), mine = CORE.levelSeed(candles, RID), L = sim.buildLevel(candles, mine.seed, 'opr-6');
async function runOf(x, entry, session, join, style) {
  const tape = [];
  if (style === 'bot') { const cfg = { ...sim.BOT_CONFIGS[x.p % sim.BOT_CONFIGS.length] }, { log } = sim.recordLog(L, (w) => sim.botInput(w, cfg)); const res = sim.runLog(L, log, { maxSteps: d.runTicks });
    for (let t = 0; t < res.steps; t++) tape.push(log.presses.some(([s0, e]) => s0 <= t && t < e) ? 1 : 0); }
  else { const every = 19 + 6 * x.p; for (let t = 0; t < d.runTicks; t++) tape.push(t % every < 8 ? 1 : 0); }
  const st = CORE.start(0, {}, { runTicks: d.runTicks, level: { candles, seed: mine.seed } });
  const hashAt = new Map();
  let steps = 0;
  for (; steps < tape.length; steps++) { CORE.step(st, [tape[steps], 0, 0, 0, 0]); if (steps + 1 === 60) hashAt.set(60, CORE.stateHash(st)); if (st.W.done) { steps++; break; } }
  hashAt.set(steps, CORE.stateHash(st));
  const local = CORE.result(st);
  let prev = GENESIS, prevMark = NO_PREVIOUS, receipts = 0;
  const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
  const eid = entryId(entry);
  for (let from = 0; from < steps;) {
    const to = from === 0 ? Math.min(60, steps) : Math.min(steps, from + 600);
    await untilMs(d.startMs + msForTicks(BigInt(join + to - 1)).ms, null);
    const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: join + from, ticks: tape.slice(from, to).map((v) => [v, 0, 0, 0, 0]), liquidations: [], loads: [] };
    const msgs = [signedBatchOf(b, (id) => ed25519.sign(id, session))];
    prev = batchId(b);
    if (hashAt.has(to)) { const m = { roundId: rid, entryId: eid, tick: join + to, stateHash: fromHex(hashAt.get(to)), inputChainHash: prev, previousHash: prevMark, sessionPubkey: entry.sessionPubkey };
      msgs.push(sign(m)); prevMark = checkpointId(m); }
    await Promise.all(NODES.map(async (n) => { for (const m of msgs) { let got; try { got = await sayAt(n, m); } catch (e) { got = e.message; } if (got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES) receipts++; } }));
    from = to;
  }
  say({ step: 'run', player: x.p, attempt: entry.attempt, entry: toHex(eid).slice(0, 16), ticks: steps, localOutcome: local.outcome, localScore: local.score, receipts });
  return local;
}

// ---- THE DAY: every player's paid join (attempt 0), its run; then free attempts 1.. for whoever has the time ----
const players = [];
for (let p = 0; p < P; p++) {
  try { players.push(await paidJoin(p)); } catch (e) { say({ step: 'paid join failed', player: p, why: e.message }); }
}
const played = await Promise.all(players.filter((x) => x.took >= needed).map(async (x) => {
  const runs = [{ attempt: 0, eid: x.eid, local: await runOf(x, x.entry, x.session, x.join, x.p === 0 ? 'bot' : 'pattern') }];
  for (let a = 1; a < A; a++) {
    if (BigInt(Date.now()) >= d.entryCloseMs - 60000n) break;
    // A FREE ATTEMPT: the round's id, no stake, no locks - taken only because this player holds attempt 0 (day-round.js dayEntryFits)
    const session = ed25519.utils.randomSecretKey(), join = ticksGone(d.startMs, BigInt(Date.now())) + 60;
    const entry = { roundId: rid, playerPubkey: x.me.pubkey, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(rand(32)), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: join, worldSecret: z32, vssSharesRef: z32, stakePoint: new Uint8Array(33), feePreimage: z32, stakeLockOutpoint: { txid: z32, outIdx: 0n }, feeLockOutpoint: { txid: z32, outIdx: 0n },
      claimKeyAttestationRef: z32, attempt: a, ...ruleOf };
    const eid = entryId(entry);
    const proof = toHex(ed25519.sign(entryProofDigest(eid), session)) + toHex(schnorr.sign(dayEntryPlayerDigest(eid), x.me.secret));
    const took = await Promise.all(NODES.map(async (n) => { const r = await fetch(`${n}/entry`, { method: 'POST', body: encodeEntryContract(entry), headers: { [ENTRY_PROOF_HEADER]: proof } }); return r.status < 300 ? 1 : (await r.text()).slice(0, 120); }));
    say({ step: 'free attempt', player: x.p, attempt: a, took: took.filter((t) => t === 1).length, refused: took.filter((t) => t !== 1).slice(0, 2) });
    if (took.filter((t) => t === 1).length >= needed) runs.push({ attempt: a, eid: toHex(eid), local: await runOf(x, entry, session, join, 'pattern') });
  }
  return { x, runs };
}));
const boards = async () => Promise.all(NODES.map(async (n) => { try { return await (await fetch(`${n}/day-board?round=${RID}`)).json(); } catch (e) { return { error: e.message }; } }));
const brief = (b) => (b && b.boards ? { final: b.final, pot: b.pot || null, players: b.boards.players.map((r) => `${r.rank}:${r.player.slice(0, 6)}:${r.score}`) } : b);
say({ step: 'board during the day', seat1: brief((await boards())[0]) });

// ---- THE DAY'S END: signed results, the final board, the settlement ----
await untilMs(d.endMs + 30000n, 'the day\'s end');
for (const { x, runs } of played) for (const r of runs) {
  let by = [];
  for (const until = Date.now() + 15 * 60000; Date.now() < until && by.length < needed;) {
    const signed = [];
    for (const n of NODES) { try { for (const one of cutSignedResults(new Uint8Array(await (await fetch(`${n}/results?round=${RID}&entry=${r.eid}`)).arrayBuffer()))) {
      const { body, signature } = splitSignedResult(one); const res = decodePlayerResult(body); let ok = false; try { ok = schnorr.verify(signature, resultId(res), res.nodePubkey); } catch { ok = false; }
      if (ok) signed.push({ signer: toHex(res.nodePubkey), outcome: res.outcome, score: Number(res.score) }); } } catch { /* asked again */ } }
    by = [...new Map(signed.map((s0) => [s0.signer, s0])).values()];
    if (by.length < needed) await wait(10000);
  }
  say({ step: 'signed result', player: x.p, attempt: r.attempt, entry: r.eid.slice(0, 16), signers: by.length, needed, outcome: by[0] && by[0].outcome, score: by[0] && by[0].score,
    agree: by.every((s0) => s0.outcome === by[0].outcome && s0.score === by[0].score), local: `${r.local.outcome}/${r.local.score}` });
}
let after = [];
for (const until = Date.now() + 20 * 60000; Date.now() < until;) { after = await boards(); if (after.every((b) => b.final)) break; await wait(15000); }
say({ step: 'board after the close', seats: after.map(brief), allAgree: new Set(after.map((b) => JSON.stringify(brief(b)))).size === 1 });
let stl = null;
for (const until = Date.now() + 30 * 60000; Date.now() < until;) {
  stl = await settlementOf({ roundId: rid, nodes: NODES });
  if (stl.ok) break;
  say({ step: 'settlement not accepted yet', why: String(stl.why).slice(0, 200) });
  await wait(30000);
}
say({ step: 'settlement', ok: !!(stl && stl.ok), txid: stl && stl.txid ? stl.txid.slice(0, 16) : null, payouts: stl && stl.moved ? stl.moved.payouts.map((y) => `${y.kind}:${String(y.pk).slice(0, 8)}:${y.msat}`) : null,
  why: stl && !stl.ok ? String(stl.why).slice(0, 300) : undefined });

// ---- WHAT EACH PLAYER COLLECTS: a payout by refund under its key; on a void day its stake (and fee lock) back by the committee's refund ----
const table = [];
for (const { x } of played) {
  const before = BigInt(await x.lc.balanceMsat());
  const mineKey = toHex(refundKeyOf(x.me.pubkey));
  const out = { player: x.p, entry: x.eid.slice(0, 16), beforeMsat: before };
  if (stl && stl.ok) {
    const at = stl.moved.payouts.map((y, i) => [y, i]).filter(([y]) => String(y.pk).toLowerCase() === mineKey);
    out.payouts = [];
    for (const [y, i] of at) {
      const fields = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: String(y.msat), claimPk: mineKey, refundPk: mineKey, expiration: 0 };
      const said = JSON.parse(await x.lc.refund(stl.txid, i, JSON.stringify(fields), toHex(x.me.secret)));
      out.payouts.push({ msat: String(y.msat), accepted: said.accepted === true, ...(said.accepted === true ? {} : { said: JSON.stringify(said).slice(0, 160) }) });
    }
  }
  out.back = [];
  for (const [l, kind] of [[x.locks.stake, 'stake'], [x.locks.fee, 'fee']]) {
    if (!l) continue;
    const f = await forfeitOf({ roundId: rid, entryId: x.eid, nodes: NODES, lock: kind });
    if (!f.ok) { out.back.push({ kind, none: String(f.why).slice(0, 140) }); continue; }
    const said = JSON.parse(await x.lc.redeem(toHex(l.outpoint.txid), Number(l.outpoint.outIdx), JSON.stringify(lockFieldsToJson(l.fields)), f.signature, toHex(x.me.secret)));
    out.back.push({ kind, accepted: said.accepted === true, ...(said.accepted === true ? {} : { said: JSON.stringify(said).slice(0, 160) }) });
  }
  await wait(3000);
  out.afterMsat = BigInt(await x.lc.balanceMsat());
  out.gainedMsat = out.afterMsat - before;
  table.push(out);
}
say({ step: 'collected', table });
process.exit(stl && stl.ok ? 0 : 1);
