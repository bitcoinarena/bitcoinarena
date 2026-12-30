// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHY A SEAT SIGNED FORFEIT, WHERE A REPLAY CANNOT SAY IT (kanban #6262, RULED 2026-12-25). 13B (the player signed two marks for one tick) and 13D (the run copies
// another entry's) demand FORFEIT 0 of a run that replays perfectly well, so a replay alone never convicts such a signer:
//
//   NOT GUILTY   on a justification, whoever hands it: it proves itself (checkForfeitReason).
//   GUILTY       on the replay's contradiction AND the signed word of enough seats of the round that they hold none (`noneNeeded`: four of seven, so with at
//                most two dishonest two of them are honest seats that held the round).
//   UNDEFINED    otherwise: silence alone gives no verdict.
//
// THE DOOR (server.js): GET /forfeit-reason?round=&entry=&ask=<32 bytes hex> answers { reason } or { none: { node, sig } }, the seat's signature over noneDigest - for
// this ask, so no old answer is shown again.
// POST /forfeit-reason hands one in. Nothing here is part of a round's or a result's bytes.
import { randomBytes } from 'node:crypto';
import { decodeEntryContract, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeCheckpoint, checkpointId, provesEquivocation, splitSigned, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { checkTranscript, decodeTranscript, encodeTranscript, flatten } from '../../arena-protocol/src/transcript.js';
import { batchId, batchTicks } from '../../arena-protocol/src/batch.js';
import { splitSignedReceipt, decodeCheckpointReceipt, receiptId, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { COPIED_RUN_MIN_CHANGES, copiedRunApplies, runInputs, sharedChanges } from '../../arena-protocol/src/copied-run.js';
import { priceFrontJudged } from '../../arena-protocol/src/price-front-cutover.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { verifyEd25519Compat } from './ed25519.js';   // as the seats' own mark door and the objection check take a mark
import { bytesHead, jsonUpTo } from './peer-read.js';
import { schnorr } from './schnorr.js';

/** One justification as JSON: two runs cut to their matched span, or two marks. */
export const FORFEIT_REASON_BYTES = 4 * 1048576;
/** Pairs read of one seat's GET /equivocation, which gives the proving ones first. */
const FORK_PAIRS_READ = 32;
const schnorrOk = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const no = (why) => ({ ok: false, why });
const same = (a, b) => toHex(a) === toHex(b);
/** How many dishonest seats a committee of the round's size stands: 2 of 7. */
const dishonest = (contract) => contract.settlementSlots - receiptsNeeded(contract.settlementSlots);
/** How many OTHER seats must sign that they hold no justification: four of seven; of two seats the one that is not accused. */
export const noneNeeded = (contract) => Math.min(contract.settlementSlots - 1, dishonest(contract) + 2);
/** What a seat signs that holds no justification for an entry's FORFEIT: for one ask. */
export const noneDigest = ({ roundId, entryId, node, ask }) => taggedHash('ARENA/v1/NoForfeitReason', Uint8Array.from([...roundId, ...entryId, ...node, ...ask]));

const nothing = (h) => h.every((v) => v === 0);
/** Two marks of the entry, signed by its session key: two different ones for one tick, or two first ones. */
async function forkHolds(reason, entry, entryId) {
  if (!Array.isArray(reason.marks) || reason.marks.length !== 2) return no('a fork is two marks');
  const [a, b] = reason.marks.map(fromHex), [x, y] = [a, b].map((m) => decodeCheckpoint(splitSigned(m).body));
  if (![x, y].every((c) => same(c.entryId, entryId) && same(c.roundId, entry.roundId))) return no('those marks are another entry\'s');
  // two chains from a later parent prove a fork only with receipts on both (ruled 2026-10-05): not from the marks alone
  if (x.tick !== y.tick && !(nothing(x.previousHash) && nothing(y.previousHash))) return no('those marks are for two ticks');
  const p = await provesEquivocation(a, b, entry.sessionPubkey, (s, m, k) => verifyEd25519Compat(s, m, k));
  return p.ok ? { ok: true, kind: 'fork', why: `the player signed two marks at tick ${Math.min(x.tick, y.tick)} (§13B)` } : no(p.why);
}

/**
 * ONE RUN OF A JUSTIFICATION, held to the round: its chain whole, every mark signed by the entry's session key and receipted by the committee's threshold - what no
 * single seat and no stranger can make. { ok, run, receivedAt(seat hex, k) } the time that seat signed for the first mark committing to the k-th input change.
 */
function runHolds({ entry, entryId, transcript, receipts }, { contract, committee }) {
  const t = decodeTranscript(transcript);
  if (!same(t.entryId, entryId) || !same(t.roundId, entry.roundId)) return no('that run is another entry\'s');
  const whole = checkTranscript(t);
  if (!whole.ok) return no(`the run's chain is broken: ${whole.why}`);
  if (!t.batches.length || !t.marks.length) return no('that run carries no inputs its marks commit to');
  if (receipts.length % SIGNED_RECEIPT_BYTES) return no('those are no signed receipts');
  const members = new Set(committee.map(toHex)), by = new Map();       // mark id -> seat -> when it says it received the mark
  for (let at = 0; at < receipts.length; at += SIGNED_RECEIPT_BYTES) {
    const s = splitSignedReceipt(receipts.subarray(at, at + SIGNED_RECEIPT_BYTES)), r = decodeCheckpointReceipt(s.body), seat = toHex(r.nodePubkey), id = toHex(r.checkpointId);
    if (!members.has(seat) || (by.has(id) && by.get(id).has(seat)) || !schnorrOk(s.signature, receiptId(r), r.nodePubkey)) continue;
    if (!by.has(id)) by.set(id, new Map());
    by.get(id).set(seat, BigInt(r.receivedAtMs));
  }
  const need = receiptsNeeded(contract.gameVerifySlots), heads = new Map(t.batches.map((b, i) => [toHex(batchId(b)), i])), marks = [];
  for (const m of t.marks) {
    const { body, signature } = splitSigned(m), c = decodeCheckpoint(body), id = checkpointId(c);
    let signed = false; try { signed = verifyEd25519Compat(signature, id, entry.sessionPubkey) === true; } catch { signed = false; }
    if (!signed) return no('a mark of that run is not signed by its session key');
    if (((by.get(toHex(id)) || new Map()).size) < need) return no(`a mark of that run carries no ${need} receipts of the round's seats`);
    marks.push({ through: heads.has(toHex(c.inputChainHash)) ? heads.get(toHex(c.inputChainHash)) : -1, seats: by.get(toHex(id)) });
  }
  const run = runInputs(entry.joinTick, flatten(t));
  const lastOf = t.batches.map((b) => { const at = batchTicks(b); return at.length ? at[at.length - 1] : -1; });
  return { ok: true, run, coveringMark: (k) => { const tick = entry.joinTick + run.changes[k - 1][0], i = lastOf.findIndex((x) => x >= tick); return marks.findIndex((m) => m.through >= i); },
    receivedAt: (seat, at) => marks[at].seats.get(seat) };
}

/** Is `reason`'s entry's run a copy of the other one's, by what the seats signed? */
function copyHolds(reason, entry, entryId, { contract, committee, sharedWorld }) {
  if (!copiedRunApplies(contract, sharedWorld)) return no('that round has no rule against copied runs');
  const of = reason.of || {}, other = decodeEntryContract(fromHex(of.entry)), otherId = entryIdOf(other);
  if (same(otherId, entryId) || !same(other.roundId, entry.roundId)) return no('the run copied is no other entry of that round');
  if (other.joinTick === entry.joinTick) return no('both joined at one tick: neither copied the other');
  const mine = runHolds({ entry, entryId, transcript: fromHex(reason.run.transcript), receipts: fromHex(reason.run.receipts) }, { contract, committee });
  if (!mine.ok) return mine;
  const theirs = runHolds({ entry: other, entryId: otherId, transcript: fromHex(of.transcript), receipts: fromHex(of.receipts) }, { contract, committee });
  if (!theirs.ok) return theirs;
  const k = COPIED_RUN_MIN_CHANGES, shared = sharedChanges(mine.run, theirs.run);
  if (shared < k) return no(`the two runs share ${shared} input changes, under ${k}`);
  const yes = { ok: true, kind: 'copy', why: `its first ${k} input changes are those of entry ${toHex(otherId).slice(0, 16)}, received earlier (§13D)` };
  // before the amended rule the later join is the copy; from it on, the one received later (copied-run.js copiedRunByReceipt, Round.copiedRun)
  if (!(Number(contract.protocolVersion) >= TWO_ZERO_VERSION || priceFrontJudged(contract))) return other.joinTick < entry.joinTick ? yes : no('the run copied joined later');
  // SO MANY SEATS SIGNED IT EARLIER THAT ONE OF THEM IS HONEST
  const [a, b] = [mine.coveringMark(k), theirs.coveringMark(k)];
  const earlier = committee.map(toHex).filter((s) => { const x = mine.receivedAt(s, a), y = theirs.receivedAt(s, b); return x !== undefined && y !== undefined && y < x; }).length;
  return earlier > dishonest(contract) ? yes : no(`${earlier} seats signed that the other run was received earlier, and ${dishonest(contract) + 1} must`);
}

/**
 * DOES THIS JUSTIFICATION HOLD? `reason` { kind: 'fork', entry, marks: [2] } or { kind: 'copy', entry, run: { transcript, receipts }, of: { entry, transcript, receipts } },
 * every value hex; `roundId`, `entryId` the accused result's; `contract` the round's, already held to it; `committee` its seats; `sharedWorld` its game's shared-world configs.
 */
export async function checkForfeitReason(reason, { roundId, entryId, contract, committee, sharedWorld = [] }) {
  try {
    const entry = decodeEntryContract(fromHex(reason.entry));
    if (!same(entryIdOf(entry), entryId) || !same(entry.roundId, roundId)) return no('that justification is about another entry');
    if (reason.kind === 'fork') return await forkHolds(reason, entry, entryId);
    if (reason.kind === 'copy') return copyHolds(reason, entry, entryId, { contract, committee, sharedWorld });
    return no('that is no justification of a FORFEIT');
  } catch (e) { return no(`the justification does not read: ${e.message}`); }
}

/** A justification's own fields and nothing beside them: what a seat keeps of one handed in. */
export const reasonOnly = (r) => (r.kind === 'fork' ? { kind: r.kind, entry: r.entry, marks: [r.marks[0], r.marks[1]] }
  : { kind: r.kind, entry: r.entry, run: { transcript: r.run.transcript, receipts: r.run.receipts }, of: { entry: r.of.entry, transcript: r.of.transcript, receipts: r.of.receipts } });

/** A canonical transcript and its receipts, cut after the first mark that commits to the `k`-th input change; hex. */
function cutRun(bytes, receipts, joinTick, k) {
  const t = decodeTranscript(bytes), run = runInputs(joinTick, flatten(t));
  if (run.changes.length < k) return null;
  const tick = joinTick + run.changes[k - 1][0], i = t.batches.findIndex((b) => { const at = batchTicks(b); return at.length > 0 && at[at.length - 1] >= tick; });
  const heads = t.batches.map((b) => toHex(batchId(b))), marks = t.marks.map((m) => decodeCheckpoint(splitSigned(m).body));
  const last = marks.findIndex((m) => heads.indexOf(toHex(m.inputChainHash)) >= i);
  if (i < 0 || last < 0) return null;
  const kept = new Set(marks.slice(0, last + 1).map((m) => toHex(checkpointId(m)))), out = [];
  for (let at = 0; at < receipts.length; at += SIGNED_RECEIPT_BYTES) {
    const one = receipts.subarray(at, at + SIGNED_RECEIPT_BYTES);
    if (kept.has(toHex(decodeCheckpointReceipt(splitSignedReceipt(one).body).checkpointId))) out.push(one);
  }
  return { transcript: toHex(encodeTranscript({ ...t, marks: t.marks.slice(0, last + 1), batches: t.batches.slice(0, heads.indexOf(toHex(marks[last].inputChainHash)) + 1) })), receipts: toHex(Buffer.concat(out)) };
}

/**
 * WHAT A SEAT THAT HELD THE ROUND ANSWERS FOR ONE ENTRY'S FORFEIT, off its own record: { reason }, { none: true } or { why }.
 */
export async function forfeitReasonHere({ round, roundId, entryId, contract, committee, sharedWorld = [], signedForfeit = false, runs = new Map() }) {
  const entries = round.entriesOf(roundId), mine = entries.find((e) => same(e.entryId, entryId));
  if (!mine) return { why: 'this seat holds no such entry' };
  const bytesOf = (e) => toHex(new Uint8Array(round.entry(e.entryId))), entry = bytesOf(mine), on = { roundId, entryId, contract, committee, sharedWorld };
  const forks = round.equivocation(roundId, entryId);
  for (const f of forks) {
    const reason = { kind: 'fork', entry, marks: [toHex(f.stored), toHex(f.offered)] };
    if ((await checkForfeitReason(reason, on)).ok) return { reason };
  }
  // A PAIR OF THE ENTRY'S MARKS HELD HERE (kanban #7621) is read before `none` is signed
  if (forks.length || round.provenEquivocation(roundId, entryId)) return { why: 'this seat holds a fork of that entry that does not prove itself without its record' };
  // `runs`, the caller's: what each entry of the round played, read once for every entry asked about
  const runOf = (e) => {
    const k = toHex(e.entryId);
    if (!runs.has(k)) { let run = null; try { run = runInputs(e.entry.joinTick, flatten(decodeTranscript(round.canonicalTranscript(roundId, e.entryId).bytes))); } catch { run = null; } runs.set(k, run); }
    return runs.get(k) ? { e, run: runs.get(k) } : null;
  };
  // a run this seat no longer holds (its transcripts go with the claim window), or never held whole, is none it can speak for
  const me = runOf(mine);
  if (!me) return { why: 'this seat does not hold that entry\'s run' };
  if (copiedRunApplies(contract, sharedWorld)) {
    const rest = entries.filter((e) => !same(e.entryId, entryId)).map((e) => ({ e, x: runOf(e) }));
    const unread = rest.find(({ e, x }) => !x && round.checkpoints(roundId, e.entryId).bytes.length);
    const shares = rest.map(({ x }) => x).filter((x) => x && sharedChanges(me.run, x.run) >= COPIED_RUN_MIN_CHANGES);
    for (const x of shares) {
      const [run, of] = [me, x].map((y) => cutRun(round.canonicalTranscript(roundId, y.e.entryId).bytes, round.receipts(roundId, y.e.entryId).bytes, y.e.entry.joinTick, COPIED_RUN_MIN_CHANGES));
      if (!run || !of) continue;
      const reason = { kind: 'copy', entry, run, of: { entry: bytesOf(x.e), ...of } };
      if ((await checkForfeitReason(reason, on)).ok) return { reason };
    }
    if (shares.length) return { why: 'that entry\'s run is shared with another one\'s, and the receipts held here do not say who came first' };
    if (unread) return { why: 'this seat does not hold every run of that round whole' };
  }
  return signedForfeit ? { why: 'this seat signed FORFEIT for that entry itself' } : { none: true };
}

/**
 * THE OTHER SEATS' GET /equivocation (kanban #7621), read before `none` is signed: every seat at once, each on its own clock. A pair read is kept here as one
 * pulled from that seat (round.js putForkPair).
 */
export async function forkAtSeats({ round, roundId, entryId, urls, fetchFn = fetch, totalMs = 2500 }) {
  const mine = round.entriesOf(roundId).find((e) => same(e.entryId, entryId));
  if (!mine) return false;
  const one = async (url) => {
    const r = await fetchFn(`${url}/equivocation?round=${toHex(roundId)}&entry=${toHex(entryId)}`, { redirect: 'error', signal: AbortSignal.timeout(totalMs) });
    if (r.status !== 200) { r.body?.cancel().catch(() => {}); throw new Error('none held'); }
    const bytes = new Uint8Array(await bytesHead(r, FORK_PAIRS_READ * 2 * SIGNED_CHECKPOINT_BYTES));
    for (let at = 0; at + 2 * SIGNED_CHECKPOINT_BYTES <= bytes.length; at += 2 * SIGNED_CHECKPOINT_BYTES) {
      const [a, b] = [bytes.slice(at, at + SIGNED_CHECKPOINT_BYTES), bytes.slice(at + SIGNED_CHECKPOINT_BYTES, at + 2 * SIGNED_CHECKPOINT_BYTES)];
      try {
        if (![a, b].every((m) => { const c = decodeCheckpoint(splitSigned(m).body); return same(c.entryId, entryId) && same(c.roundId, roundId); })) continue;
        if (!(await provesEquivocation(a, b, mine.entry.sessionPubkey, (s, m, k) => verifyEd25519Compat(s, m, k))).ok) continue;
      } catch { continue; }
      // (one mark in two encodings is no pair: putForkPair)
      if (round.pairKept(entryId, a, b) || round.putForkPair({ a, b, peer: url })) return true;
    }
    throw new Error('no pair that proves itself');
  };
  return Promise.any([...new Set(urls)].map(one)).catch(() => false);
}

/**
 * THE ROUND'S SEATS, ASKED ALL AT ONCE UNDER ONE TIME LIMIT: `seats` [{ key (hex), url }]; the accused for its justification only, its word that there is none counts for nothing. { justified: why } on the first justification that holds,
 * else { none: how many of them signed that they hold none }.
 */
export async function askForfeitReason({ seats, accused, roundId, entryId, contract, committee, sharedWorld = [], fetchFn = fetch, totalMs = 6000, ask = randomBytes(32) }) {
  const members = new Set(committee.map(toHex)), said = new Set(), stop = new AbortController();
  let found, timer; const hit = new Promise((res) => { found = res; });
  const over = new Promise((res) => { timer = setTimeout(res, totalMs); });
  const one = async ({ key, url }) => {
    const r = await fetchFn(`${String(url).replace(/(?<!\/)\/+$/, '')}/forfeit-reason?round=${toHex(roundId)}&entry=${toHex(entryId)}&ask=${toHex(ask)}`, { signal: stop.signal });
    if (!r.ok) return;
    const a = await jsonUpTo(r, FORFEIT_REASON_BYTES);
    if (a && a.reason) { const c = await checkForfeitReason(a.reason, { roundId, entryId, contract, committee, sharedWorld }); if (c.ok) found({ justified: c.why }); return; }
    if (a && a.none && key !== toHex(accused) && String(a.none.node).toLowerCase() === key && schnorrOk(fromHex(String(a.none.sig)), noneDigest({ roundId, entryId, node: fromHex(key), ask }), fromHex(key))) said.add(key);
  };
  const asked = [...new Map(seats.map((s) => [String(s.key).toLowerCase(), s.url])).entries()].filter(([key, url]) => url && members.has(key)).map(([key, url]) => ({ key, url }));
  try { return (await Promise.race([hit, over, Promise.all(asked.map((s) => one(s).catch(() => {})))]).then((x) => (x && x.justified ? x : null))) || { none: said.size }; }
  finally { clearTimeout(timer); stop.abort(); }
}

/**
 * THE VERDICT ON A SIGNER OF FORFEIT WHOM A REPLAY CONTRADICTS: { verdict, why }. `own()` -> forfeitReasonHere's answer where this seat held the round, and any
 * justification handed in here ({ reason }), or null; `asked()` askForfeitReason's.
 */
export async function forfeitVerdict({ contract, own, asked, check }) {
  for (const reason of await own()) { const c = await check(reason); if (c.ok) return { verdict: false, why: `the FORFEIT is the rules': ${c.why}` }; }
  const a = await asked();
  if (a.justified) return { verdict: false, why: `the FORFEIT is the rules': ${a.justified}` };
  const need = noneNeeded(contract);
  if (a.none >= need) return { verdict: true, why: `${a.none} seats of the round signed that they hold no reason for that FORFEIT` };
  return { verdict: undefined, why: `the accused signed FORFEIT, which a replay alone does not contradict: ${a.none} of the ${need} seats needed signed that they hold no reason for it` };
}
