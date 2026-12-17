// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A HOSTED CLIENT (kanban #3991 part 2, #3926 step 6, spec §25A.8, §25B): the game at a node's own address, for one entry of
// a day round. Built into tools/hosted-games/opr.js (tools/hosted-games/opr-build.mjs) with the simulation, the core, the renderer, the
// frame clock, the sound and the protocol's batch and mark encoders; the HTML around it is tools/hosted-games/client.mjs's.
//
// THE ENTRY IS MADE ON THE LOGIN PAGE BEFORE THE HAND-OVER (part 1, arena-client day-entry.js): the handoff names it, with the session key it
// was made under. This client holds no money and makes no entry. What it does:
//   1. reads the entry from the round's nodes (GET /entry) - its id must be the handoff's, its session key the handoff's - and from it the
//      attempt and the join tick: the run's own clock (hosted-plan.js);
//   2. reads the day's level from the round's nodes (GET /day-board at every seat): the level as many seats name as a result needs, and the
//      seed derived here again by the core from the candles and the round (CORE.levelSeed) - never the hoster's word alone;
//   3. plays the run in the round's real time from its join tick: every tick's jump goes into the core, the screen draws the core's world;
//      the inputs go to EVERY seat of the round as signed batches (the session key, WebCrypto Ed25519) with marks at tick 60 and at the
//      run's end, over each seat's /play socket - the hoster carries nothing;
//   4. shows the result (the core's own, and the run as the seats replayed it), the day's board as the seats rank it (provisional until the
//      day's end), and the result as the committee signs it once the day is closed - then back to the login page.
// A reload goes on: the presses of the ticks already signed, the chain's heads and the signed bytes not yet delivered are kept in this tab's
// storage of this origin - written before the first message of a cut leaves (kanban #4773), re-sent after a reload, never signed again.
import { CORE } from "../../src/sim/core.js";
import { MAX_STEPS, GAME_VERSION } from "../../src/sim/constants.js";
import { resultOf } from "../../src/sim/replay.js";
import { fit, drawWorld, usd } from "./render.js";
import { makeAudio, snapWorld, worldEvents } from "./audio.js";
import { snapMovers, drawBetween } from "./frameloop.js";
import { RULES, RULES_TITLE, hintText } from "./rules.js";
import { receiptsNeeded } from "../../../arena-protocol/src/threshold.js";
import { SIGNED_RECEIPT_BYTES, splitSignedReceipt, decodeCheckpointReceipt, receiptId } from "../../../arena-protocol/src/receipt.js";
import { splitSigned, decodeCheckpoint, checkpointId } from "../../../arena-protocol/src/checkpoint.js";
import { bytesUpTo } from "../../../arena-client/src/reread.js";
// THE ENTRY AS THE TREE DECODES IT (measured on a devnet: the games' frozen client library, built before #3990, refuses a day round's entry -
// its attempt marker is "something after the entry" there): this script carries the protocol's own decoder and id
import { decodeEntryContract, entryId, runTicksForEntry } from "../../../arena-protocol/src/contracts.js";
import { roundEndMs } from "../../../arena-protocol/src/first-mark.js";
import { FIRST_MARK, LAG_MS, batchEnd, marksAt, dueMs, ticksDue, batchMessages, FIRST_PREVIOUS_MARK, agreedLevel, agreedBoard, coreCandles, entryRefusal,
  boardRows, runOf, clock, keptRun, readKept, heldAt, cutsOf, agreedPot, potTerms, sharePct } from "./hosted-plan.js";

const W0 = window;
W0.ARENA_OPR_HOSTED = { cutsOf, batchEnd, marksAt, dueMs, ticksDue, agreedLevel, agreedBoard, agreedPot, coreCandles, entryRefusal, boardRows, runOf, clock, keptRun, readKept, heldAt, FIRST_MARK, LAG_MS };
const C = W0.ARENACLIENT, A = W0.ARENA_HOSTED;
const O = W0.ARENA_OPR_HOSTED;
const $ = (id) => document.getElementById(id);
const say = (t, bad) => { const el = $("say"); if (el) { el.textContent = t; el.className = "why" + (bad ? " bad" : ""); } };
const sheet = (id) => { for (const s of ["intro", "result", "rules"]) $(s).hidden = s !== id; };
const store = (() => { try { return W0.sessionStorage; } catch (e) { return null; } })();
const finePointer = () => { try { return matchMedia("(pointer: fine)").matches; } catch (_) { return false; } };
const step = (s, extra) => { if (A && A.step) A.step(s, extra); };
const stop = (why) => { step("stopped", { why }); sheet("intro"); say("Not played: " + why, true); O.stopped = why; };
const short = (h) => String(h || "").slice(0, 8);

// ---------- input: one button, as the game's own page (tap anywhere on the field, Space, ArrowUp, W) ----------
const input = { jump: false, seen: false, letGo: false };
let playing = false;
const press = () => { input.jump = true; input.seen = false; input.letGo = false; };
const release = () => { if (input.seen) input.jump = false; else input.letGo = true; };
const KEYS = { Space: 1, ArrowUp: 1, KeyW: 1 };
addEventListener("keydown", (e) => { if (!KEYS[e.code]) return; if (!e.repeat) press(); if (playing) e.preventDefault(); });
addEventListener("keyup", (e) => { if (KEYS[e.code]) release(); });
document.addEventListener("pointerdown", (e) => { if (playing && !e.target.closest("#sndBtn, #back")) { press(); if (e.cancelable) e.preventDefault(); } }, { passive: false });
["pointerup", "pointercancel"].forEach((ev) => document.addEventListener(ev, () => { if (input.jump) release(); }));
["touchstart", "touchmove", "gesturestart", "dblclick"].forEach((ev) => document.addEventListener(ev, (e) => { if (playing && e.cancelable && !(e.target.closest && e.target.closest("#sndBtn, #back"))) e.preventDefault(); }, { passive: false }));
document.addEventListener("contextmenu", (e) => { if (playing) e.preventDefault(); });
let audio = null; try { audio = makeAudio({ store: W0.localStorage }); } catch (_) { audio = null; }
for (const ev of ["pointerup", "touchend", "click", "keydown"]) document.addEventListener(ev, () => { if (!audio) return; audio.unlock(); if (playing && audio.mode === "on") audio.startMusic(); }, { capture: true, passive: true });
const paintSound = () => { const b = $("sndBtn"); if (!b) return; if (!audio) { b.hidden = true; return; } const m = audio.mode; b.textContent = m === "on" ? "🔊" : m === "fx" ? "🔉" : "🔇"; b.setAttribute("aria-label", m === "on" ? "Sound: music and effects" : m === "fx" ? "Sound: effects only" : "Sound off"); };
$("sndBtn").onclick = (e) => { e.stopPropagation(); if (!audio) return; audio.unlock(); audio.next(); if (playing && audio.mode === "on") audio.startMusic(); paintSound(); };
$("sndBtn").addEventListener("pointerdown", (e) => e.stopPropagation());
$("back").onclick = () => { if (A && A.back) A.back("the player"); };
$("againBtn").onclick = () => { if (A && A.back) A.back("the player"); };
$("rulesLink").onclick = (e) => { e.preventDefault(); const ol = $("rulesList"); $("rulesTitle").textContent = RULES_TITLE; if (!ol.childElementCount) for (const [k, v] of RULES) { const li = document.createElement("li"), b = document.createElement("b"); b.textContent = k + ". "; li.append(b, v); ol.append(li); } sheet("rules"); };
$("rulesBack").onclick = () => sheet(O.result ? "result" : "intro");

// ---------- the seats ----------
/** One message to one seat's /play socket: its answer (text, or bytes - a receipt). */
function sayAt(seat, bytes) {
  return new Promise((ok, no) => {
    let ws; try { ws = new WebSocket(seat.replace(/^http/, "ws") + "/play"); } catch (e) { no(e); return; }
    ws.binaryType = "arraybuffer";
    const t = setTimeout(() => { try { ws.close(); } catch (_) { /* closed */ } no(new Error("no answer in 20 s")); }, 20000);
    ws.onopen = () => ws.send(bytes);
    ws.onmessage = (m) => {
      clearTimeout(t); try { ws.close(); } catch (_) { /* closed */ }
      const n = typeof m.data === "string" ? m.data.length : m.data.byteLength;
      if (n > PLAY_ANSWER_MAX) no(new Error("its answer is more than " + PLAY_ANSWER_MAX + " bytes"));   // kanban #4760: not kept nor counted
      else ok(typeof m.data === "string" ? m.data : new Uint8Array(m.data));
    };
    ws.onerror = () => { clearTimeout(t); no(new Error("the node did not take the socket")); };
  });
}
// ONE SEAT'S ANSWER IS READ UP TO A BOUND (kanban #4760, as #2740/#3835/#4125 on the login page): getJson took r.json() whole, so ONE seat
// answering GET /day-board with a valid board behind hundreds of MB of whitespace (a gzip bomb: ~0.1 MB on the wire, inside the 6 s limit)
// made every player's page inflate and parse it on its main thread - at the level read before the run (a phone tab killed, the attempt lost)
// and on every replay poll - and still counted it as that seat's board. Now each answer is counted as it arrives and dropped past its bound:
// a seat over it is a seat that did not answer. A day board (the day's candles and a row per entry) stays far under DAY_BOARD_ANSWER_MAX.
const DAY_BOARD_ANSWER_MAX = 4 * 1024 * 1024, ENTRY_ANSWER_MAX = 64 * 1024, PLAY_ANSWER_MAX = 64 * 1024;
const getJson = (u, ms = 6000, max = DAY_BOARD_ANSWER_MAX) => fetch(u, { signal: AbortSignal.timeout(ms), cache: "no-store" })
  .then((r) => (r.ok ? bytesUpTo(r, max).then((b) => new Response(b).json()) : null)).catch(() => null);
const boards = (seats, rid) => Promise.all(seats.map((s) => getJson(s + "/day-board?round=" + rid)));
// ONLY THE HANDED-OVER ENTRY COUNTS AS AN ANSWER (kanban #4670): any decodable body was taken, so one seat of rank 0 answering GET /entry
// with another entry of the round (another player's, or one of its own making) stopped every player's run at entryRefusal - though the other
// seats held the right one. An entry whose id is not the asked one is no answer: the next seat is asked.
function entryAt(seats, eid, i = 0) {
  if (i >= seats.length) return Promise.resolve(null);
  return fetch(seats[i] + "/entry?id=" + eid, { signal: AbortSignal.timeout(6000) })
    .then((r) => (r.ok ? bytesUpTo(r, ENTRY_ANSWER_MAX).then((b) => decodeEntryContract(b)) : null))
    .then((e) => (e && C.toHex(entryId(e)) === String(eid).toLowerCase() ? e : null)).catch(() => null)
    .then((e) => e || entryAt(seats, eid, i + 1));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the game ----------
if (!A || !A.ready || !C) { stop("this page lacks the client library"); }
else A.ready.then(async () => {
  const h = A.handoff, seats = A.seats, rid = h.round;
  $("who").textContent = "Round " + short(rid) + " · hosted by node " + short(h.hoster) + " at " + location.host + " (rank " + h.rank + ") · run by " + h.committee.length + " nodes";
  if (!h.entry) return stop("an Orange Pill Run entry is made on your login page before it hands you over, and this hand-over carries none");
  say("Reading your entry from the round's nodes …");
  const entry = await entryAt(seats, h.entry);
  const bad = entryRefusal(entry, h, A.sessionPubHex, { toHex: C.toHex, entryId });
  if (bad) return stop(bad);
  const round = A.round, startMs = Number(round.startTimeMs), join = entry.joinTick;
  const needed = receiptsNeeded(round.gameVerifySlots);
  // THE DAY AND ITS LEVEL, as the seats name it
  say("Reading today's level from the round's nodes …");
  let bs = [], lv = { ok: false, why: "not read" };
  for (let n = 0; n < 24; n++) { bs = await boards(seats, rid); lv = agreedLevel(bs, needed); if (lv.ok) break; say(lv.why + " - asking again …"); await wait(5000); }
  if (!lv.ok) return stop(lv.why);
  // THE RUN'S LENGTH AND THE DAY'S END ARE THE SIGNED ROUND'S, NOT ONE SEAT'S (kanban #4546): they were read from the first /day-board that
  // carried a `day` - one seat of rank 0 answering the agreed level with runTicks: 1 ended every player's run after one tick (FAILED, an
  // attempt spent). Now the run is the contract's blockTicks from the join tick (a day round's own clock, as every seat replays it,
  // plugins.js), the day's end the contract's (first-mark.js roundEndMs), and the attempt count shown only one that `needed` seats name.
  let runTicks = 0, endMs = NaN;
  // (the core caps a longer run at its own RUN_TICKS, as it does in every seat's replay - CORE.start)
  try { runTicks = Math.min(CORE.RUN_TICKS, runTicksForEntry(join, round.blockTicks, true)); endMs = Number(roundEndMs(round)); } catch (e) { return stop("the round names no run length: " + e.message); }
  const named = new Map(); for (const b of bs) { const n = b && b.day ? Number(b.day.attempts) : NaN; if (Number.isInteger(n) && n > 0) named.set(n, (named.get(n) || 0) + 1); }
  const attempts = ([...named].find(([, c]) => c >= needed) || [0])[0];
  // A PAID DAY (kanban #5125 rule 9): the stake, the players and the pot as `needed` seats name them; a free day shows none of it
  const ap = agreedPot(bs, needed);
  const candles = coreCandles(lv.level.candles);
  // the seed derived here again: the same candles and round give the same level at every seat and in every page (CORE.levelSeed, ruling 12050 Q2)
  say("Building the level …");
  await wait(30);
  const own = CORE.levelSeed(candles, rid, { version: GAME_VERSION });
  if (own.seed !== lv.level.seed) return stop("the level the nodes name is not the one this game derives from the day's chart (seed " + lv.level.seed + ", here " + own.seed + ")");
  const st = CORE.start(0, { version: GAME_VERSION }, { runTicks, level: { candles, seed: own.seed } });
  const W = st.W, L = st.L;
  O.run = { round: rid, entry: h.entry, attempt: entry.attempt, attempts, joinTick: join, runTicks, seed: own.seed, levelSeats: lv.seats, startMs, endMs, needed };
  step("level", { seed: own.seed, seats: lv.seats, attempt: entry.attempt, joinTick: join });
  $("modeTag").textContent = attempts ? "Attempt " + (Number(entry.attempt) + 1) + "/" + attempts : "Day round";
  {
    const cs = candles, open = cs[0][1], lastC = cs[cs.length - 1][4], ch = (lastC - open) / open * 100, el = $("iPrice"); el.textContent = "";
    const bb = document.createElement("b"), sp = document.createElement("span"), sm = document.createElement("small");
    bb.textContent = "BTC " + usd(lastC); sp.className = ch >= 0 ? "up" : "dn"; sp.textContent = (ch >= 0 ? "▲ " : "▼ ") + Math.abs(ch).toFixed(1) + "% in 24 h";
    sm.textContent = "the day's chart, as " + lv.seats + " of the round's nodes hold it"; el.append(bb, sp, sm);
    const dl = $("iFacts"); dl.textContent = ""; dl.hidden = false;
    const facts = [["Attempt", attempts ? (Number(entry.attempt) + 1) + " of " + attempts : String(Number(entry.attempt) + 1)], ["Run", Math.round(runTicks / 60) + " s at most"], ["Board until", Number.isFinite(endMs) ? new Date(endMs).toISOString().slice(11, 16) + " UTC" : "-"]];
    if (ap.ok) facts.push(["Stake", ap.pot.stakeSat.toLocaleString("en-US") + " sat"], ["Pot", ap.pot.potSat.toLocaleString("en-US") + " sat · " + ap.pot.players + " players"]);
    O.pot = ap.ok ? ap.pot : null;
    if (ap.ok) $("iLine").textContent = "Run yesterday's Bitcoin chart. " + potTerms(ap.pot) + ".";
    for (const [k, v] of facts) {
      const d = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd"); dt.textContent = k; dd.textContent = v; d.append(dt, dd); dl.append(d);
    }
  }
  fit(); drawWorld(W, []);

  // THE RUN SO FAR (a reload): the ticks already signed, played again as they were; nothing after them was ever sent. The cuts signed but
  // not reported delivered are sent again below as the same bytes (kanban #4773).
  const keptKey = "arena.hosted.opr." + h.entry;
  const tape = [];
  let steps = 0, from = 0, prev = C.GENESIS, prevMark = FIRST_PREVIOUS_MARK, receipts = 0, sentTo = 0, signedTo = 0, over = false;
  const pending = [];
  const k = readKept((() => { try { return JSON.parse(store.getItem(keptKey) || "null"); } catch (e) { return null; } })());
  if (k) {
    for (let t = 0; t < k.sentTo; t++) { const j = heldAt(k.presses, t) ? 1 : 0; tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); }
    steps = from = sentTo = signedTo = k.sentTo; prev = k.prev; prevMark = k.prevMark; receipts = k.receipts;
    over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
    step("resumed", { sentTo, over });
  }
  const presses = (n) => { const out = []; let down = -1; for (let t = 0; t < n; t++) { if (tape[t] && down < 0) down = t; else if (!tape[t] && down >= 0) { out.push([down, t]); down = -1; } } if (down >= 0) out.push([down, n]); return out; };
  // WRITE AHEAD (kanban #4773): the heads kept are those of the last cut SIGNED (signedTo), with the signed bytes of every cut not yet reported
  // (pending) - kept before its first message leaves. Kept only after the report, a tab that died in between signed those ticks again.
  const keep = () => { try { store.setItem(keptKey, JSON.stringify(keptRun(presses(signedTo), signedTo, prev, prevMark, receipts, pending))); } catch (e) { /* no storage: a reload starts over */ } };

  // THE WIRE: batches and marks, signed by the session key, to every seat in order - ONE QUEUE PER SEAT (kanban #4629). One chain for all
  // seats behind Promise.all let one seat that takes the /play socket and never answers (3 tries x 20 s each message) hold every later batch
  // and the run's last mark back from EVERY seat for minutes, past the lag bound the honest seats refuse a mark at (round.js #3704, final
  // #4275): one seat voided an honest run. Now the messages are built in order on their own chain (no seat waited on), each seat sends its
  // copies in order on its own queue (a slow seat delays only its own copy), and a cut is reported once `needed` seats took all of it.
  const sign = async (bytes) => new Uint8Array(await crypto.subtle.sign("Ed25519", A.sessionKey, bytes));
  const sessionPubkey = A.sessionPub, roundId = C.fromHex(rid), entryIdBytes = C.fromHex(h.entry);
  const sent = O.sent = [];
  const queues = new Map(seats.map((s) => [s, Promise.resolve()]));
  let built = Promise.resolve(), chain = Promise.resolve();
  // A RECEIPT IS COUNTED ONLY WHEN IT IS ONE (kanban #4569): every /play answer of SIGNED_RECEIPT_BYTES was counted, unread, for every
  // message to that seat - the batch's too. One seat answering the batch and the mark with junk of that length counted twice: 3 seats
  // holding the run's last mark were shown as "held by 5" (5 needed), and the player was never warned. Now only the mark's answer counts,
  // once it decodes to a receipt of THIS mark (checkpointId), signed (receiptId, BIP-340) by a node key the handoff's committee names for
  // the seat that answered; and a node counts once per mark. Anything else is that seat's refusal. Without a verifier nothing counts.
  const originOf = (e) => (A.httpOf ? A.httpOf(e) : ((m) => (m ? m[1].toLowerCase().replace(/^ws/, "http") + "://" + m[2].toLowerCase() : null))(/^(wss?|https?):\/\/([^/?#]+)/i.exec(String(e))));
  const seatKeys = new Map();
  for (const c of h.committee || []) { const o = originOf(c && c.endpoint); if (!o) continue; if (!seatKeys.has(o)) seatKeys.set(o, new Set()); seatKeys.get(o).add(String(c.node).toLowerCase()); }
  const curve = A.verify || (W0.ARENA_CURVE && W0.ARENA_CURVE.verify ? (sig, msg, key) => { try { return !!W0.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } } : null);
  const markIdOf = (msgs) => { try { return msgs.length === 2 ? C.toHex(checkpointId(decodeCheckpoint(splitSigned(msgs[1]).body))) : null; } catch (e) { return null; } };
  /** The node key (hex) that signed `bytes` as seat `s`'s receipt of mark `markId` (hex), or null. */
  const receiptBy = (s, bytes, markId) => {
    try {
      const { body, signature } = splitSignedReceipt(bytes), r = decodeCheckpointReceipt(body), key = C.toHex(r.nodePubkey);
      if (!curve || !markId || C.toHex(r.checkpointId) !== markId || !(seatKeys.get(s) || new Set()).has(key)) return null;
      return curve(signature, receiptId(r), r.nodePubkey) ? key : null;
    } catch (e) { return null; }
  };
  const toSeat = async (s, msgs, row, mark) => {
    let whole = true;
    for (const [i, m] of msgs.entries()) {
      let got = null;
      for (let tries = 0; tries < 3; tries++) {
        try { got = await sayAt(s, m); break; } catch (e) { got = "error " + e.message; await wait(1500); }
      }
      const by = i === 1 && got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES ? receiptBy(s, got, mark.id) : null;
      if (by) { if (!mark.held.has(by)) { mark.held.add(by); row.receipts++; } }
      else if (i === 0 && typeof got === "string" && /^\d+$/.test(got)) row.batches++;
      else { whole = false; if (row.refusals.length < 3) row.refusals.push(s.replace(/^https?:\/\//, "") + ": " + (got instanceof Uint8Array ? got.length + " bytes" + (got.length === SIGNED_RECEIPT_BYTES ? ", not its receipt of this mark" : "") : String(got).slice(0, 120))); }
    }
    return whole;
  };
  /** Queues the cut's messages at every seat; resolves with its row once `needed` seats took every message or every seat is done. */
  const deliver = (msgs, cut) => new Promise((done) => {
    const row = { from: cut[0], to: cut[1], batches: 0, receipts: 0, refusals: [] };
    const mark = { id: markIdOf(msgs), held: new Set() };   // kanban #4569: the mark's id, and the nodes whose receipt of it counted
    let whole = 0, settled = 0;
    const one = (ok) => { whole += ok ? 1 : 0; settled++; if (whole >= needed || settled === seats.length) done(row); };
    for (const s of seats) {
      const q = queues.get(s).then(() => toSeat(s, msgs, row, mark)).then(one, () => one(false));
      queues.set(s, q);
    }
  });
  /** Reports a cut once delivered (in cut order): its row, the receipts of its mark, and the kept run without it. */
  const report = (r, a, b, mark) => {
    chain = chain.then(async () => {
      const { p, row: rowOf } = await r;
      const row = await rowOf;
      sent.push(row);
      if (mark) receipts = row.receipts;
      const at = pending.indexOf(p); if (at >= 0) pending.splice(at, 1);
      sentTo = b; keep();
      step("sent", { from: a, to: b, batches: row.batches, receipts: mark ? row.receipts : null, refusals: row.refusals });
      if (mark && row.receipts < needed) pill("bad", "Your run is held by " + row.receipts + " of the " + needed + " nodes it needs");
      else if (mark) pill("ok", "Held by " + row.receipts + " nodes");
    }).catch((e) => { step("not sent", { from: a, to: b, why: e.message }); pill("bad", "Not sent: " + e.message); });
  };
  const cut = (a, b, mark) => {
    const ticks = tape.slice(a, b), stateHash = mark ? CORE.stateHash(st) : null;
    const r = built = built.then(async () => {
      const r = await batchMessages({ roundId, entryId: entryIdBytes, joinTick: join, from: a, to: b, ticks, prev, prevMark, stateHash, sessionPubkey, sign });
      prev = r.prev; prevMark = r.prevMark;
      // kanban #4773: kept (with its signed bytes) BEFORE the first message leaves
      const p = { from: a, to: b, mark: !!stateHash, msgs: r.msgs };
      pending.push(p); signedTo = b; keep();
      return { p, row: deliver(r.msgs, [a, b]) };
    });
    built = r.catch(() => {});   // a cut that failed to build does not stop the cuts after it from being built (as the one chain did)
    report(r, a, b, !!stateHash);
  };
  const pill = (kind, text) => { const p = $("pill"); p.hidden = !text; p.className = kind || ""; p.textContent = text || ""; };
  // AFTER A RELOAD (kanban #4773): the cuts signed before it but not reported delivered go to every seat again AS THEY WERE SIGNED - a seat
  // that holds them takes the same batch again (round.js: a batch already seen), and no second batch or mark is ever signed for those ticks
  if (k) for (const p of k.pending) { pending.push(p); report(Promise.resolve({ p, row: deliver(p.msgs, [p.from, p.to]) }), p.from, p.to, p.mark); }

  // THE LOOP: a tick is stepped once it is due on the round's clock (never ahead of it), every frame drawn between the last two ticks
  let snap = audio ? snapWorld(W) : null, prevMovers = null;
  const jumpNow = () => { input.seen = input.seen || input.jump; return input.jump ? 1 : 0; };
  const tickOnce = () => {
    prevMovers = snapMovers(W);
    const j = jumpNow();
    tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); steps++;
    if (input.letGo && input.seen) { input.jump = false; input.letGo = false; }
    if (audio) { const n = snapWorld(W); for (const e of worldEvents(snap, n)) audio.play(e); snap = n; }
    over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
    if (steps === batchEnd(from) || over) { cut(from, steps, marksAt(steps, steps, over)); from = steps; }
  };
  const countdown = () => {
    const left = dueMs(startMs, join, 0) + LAG_MS - Date.now();
    say(left > 0 ? "Your run starts in " + clock(left) + ". Tap, click or press Space to jump." : "Your run is on.");
    return left;
  };
  const loop = () => {
    if (over) return finish();
    const now = Date.now(), due = ticksDue(startMs, join, now, runTicks);
    if (due > 0 && !playing) {
      playing = true; sheet(null); document.body.classList.add("playing");
      if (steps < due - 5) step("late", { behindTicks: due - steps });
      step("running", { joinTick: join, due });
      if (audio) { audio.unlock(); audio.startMusic(); }
      const hint = $("hint"); hint.textContent = hintText(finePointer()); hint.hidden = false; setTimeout(() => { hint.hidden = true; }, 3000);
    }
    if (!playing) { countdown(); drawWorld(W, []); requestAnimationFrame(loop); return; }
    while (steps < due && !over) tickOnce();
    const alpha = steps ? Math.max(0, Math.min(1, (now - LAG_MS - dueMs(startMs, join, steps - 1)) / (34125 / 2048))) : 1;
    drawBetween(W, prevMovers, alpha, (fr) => drawWorld(W, [], fr));
    if (over) return finish();
    requestAnimationFrame(loop);
  };

  // THE END: the core's result, the run as the seats hold it, the day's board, the committee's signed result
  let finished = false;
  async function finish() {
    if (finished) return; finished = true;
    playing = false; document.body.classList.remove("playing"); if (audio) audio.stopMusic(); $("hint").hidden = true;
    drawWorld(W, []);
    const res = resultOf(W), core = CORE.result(st);
    O.local = { outcome: core.outcome, score: core.score, steps, timeS: res.timeS, finished: res.finished, bot: core.bot ? core.bot.score : null };
    step("over", O.local);
    $("rTitle").textContent = res.finished ? "Flag reached in " + res.timeS.toFixed(1) + " s" : "Run over";
    const t = $("rScore"); t.textContent = "";
    const row = (a, v, cls) => { const tr = t.insertRow(), x = tr.insertCell(), y = tr.insertCell(); x.textContent = a; y.textContent = v; if (cls) y.className = cls; };
    for (const [k2, v] of Object.entries(res.parts || {})) if (typeof v === "number") row(k2, v.toLocaleString("en-US"));
    row("Score", core.score.toLocaleString("en-US"), "tot");
    sheet("result");
    O.result = { local: O.local };
    const rEntry = $("rEntry"), rSay = $("rSay");
    rEntry.className = "entry wait"; rEntry.textContent = "Sending the last of your run to the round's nodes …";
    await chain;
    const last = sent[sent.length - 1];
    O.result.receipts = last ? last.receipts : receipts;
    rEntry.className = "entry " + (O.result.receipts >= needed ? "ok" : "bad");
    rEntry.textContent = O.result.receipts >= needed ? "Your run is held by " + O.result.receipts + " of the round's " + seats.length + " nodes."
      : "Only " + O.result.receipts + " of the round's nodes took your run's last mark (" + needed + " needed).";
    // THE DAY'S BOARD, as the seats replay it (provisional until the day's end); this run on it once the seats have replayed it
    const paintBoard = (b) => {
      const tb = $("bTable"); tb.textContent = "";
      const { rows, own } = boardRows(b, h.entry ? C.toHex(entry.playerPubkey) : "", { top: 10 });
      const add = (x, gap) => { const tr = tb.insertRow(); tr.className = [x.me ? "me" : "", gap ? "gap" : ""].join(" ").trim(); for (const v of [x.rank, short(x.player), x.score.toLocaleString("en-US"), String(x.outcome || "").toLowerCase()]) { const td = tr.insertCell(); td.textContent = String(v); } };
      for (const x of rows) add(x);
      if (own) add(own, true);
      if (!rows.length) { const tr = tb.insertRow(); const td = tr.insertCell(); td.textContent = "No ranked run yet"; }
      $("bLine").textContent = (b.final === true ? "Today's board, final" : "Today's board, provisional until " + new Date(endMs).toISOString().slice(11, 16) + " UTC") + " · " + (b.boards && b.boards.players ? b.boards.players.length : 0) + " players";
    };
    // kanban #4597: only a board `needed` seats name identically is painted (final only when they all say final), never one seat's answer
    const showBoard = (got) => {
      showPot(got);
      const ab = agreedBoard(got, needed);
      if (!ab.ok) { if (!O.board) $("bLine").textContent = "Today's board: " + ab.why; return; }
      const b = ab.board; paintBoard(b);
      O.board = { final: b.final === true, players: (b.boards.players || []).length, rank: ((b.boards.players || []).find((r) => r.entryId === h.entry) || {}).rank || null };
    };
    // THE PAID DAY'S POT (kanban #5125 rule 9): stake, players, pot, each place's share and payout so far, and this player's place - only as
    // `needed` seats name it, and only where this client's page has the room for it (a client without #potLine shows none)
    const showPot = (got) => {
      const line = $("potLine"), tb = $("pTable");
      if (!line) return;
      const ap2 = agreedPot(got, needed);
      if (!ap2.ok) { if (!ap2.free && !O.potShown) line.textContent = "Today's pot: " + ap2.why; return; }
      const p = ap2.pot, me = C.toHex(entry.playerPubkey), mineAt = p.ranking.find((r) => r.player === me);
      O.pot = p; O.potShown = true;
      line.hidden = false;
      line.textContent = p.refunded ? "Today's pot: " + p.players + " players - every stake is refunded (" + potTerms(p) + ")."
        : "Today's pot: " + p.potSat.toLocaleString("en-US") + " sat from " + p.players + " players" + (p.decided ? ", final" : ", provisional") + (mineAt ? " · your place " + mineAt.place : "") + ". " + potTerms(p) + ".";
      if (!tb) return;
      tb.textContent = ""; tb.hidden = false;
      p.shares.forEach((bp, i) => {
        const r = p.ranking.find((x) => x.place === i + 1), tr = tb.insertRow();
        if (r && r.player === me) tr.className = "me";
        for (const v of ["#" + (i + 1), sharePct(bp), r ? short(r.player) : "-", r ? r.payoutSat.toLocaleString("en-US") + " sat" : "-"]) { const td = tr.insertCell(); td.textContent = v; }
      });
    };
    let mine = null, agreeing = 0;
    for (let n = 0; n < 40 && !(mine && agreeing >= needed); n++) {
      const got = await boards(seats, rid);
      const runs = got.map((b) => runOf(b, h.entry)).filter((r) => r && r.outcome);
      const by = new Map(); for (const r of runs) { const key = r.outcome + "/" + r.score; by.set(key, (by.get(key) || 0) + 1); }
      const top = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top) { agreeing = top[1]; mine = runs.find((r) => r.outcome + "/" + r.score === top[0]); }
      showBoard(got);
      rSay.textContent = mine ? "The round's nodes replayed your run: " + String(mine.outcome).toLowerCase() + ", " + Number(mine.score).toLocaleString("en-US") + " (" + agreeing + " agree)." : "Waiting for the round's nodes to replay your run …";
      if (!(mine && agreeing >= needed)) await wait(3000);
    }
    O.result.seats = mine ? { outcome: mine.outcome, score: mine.score, agreeing, same: mine.score === core.score } : null;
    step("replayed", O.result.seats);
    // THE SIGNED RESULT: the committee signs the day's results at its end; a day that ends soon is waited for, a later one the login page reads
    const left = endMs - Date.now();
    if (!(left < 20 * 60000)) { rSay.textContent += " The round's nodes sign the day's results at " + new Date(endMs).toISOString().slice(11, 16) + " UTC; your login page shows them then."; step("shown", { signedLater: true }); return; }
    rSay.textContent += " The day ends in " + clock(left) + ": its signed result follows then.";
    await wait(Math.max(0, left));
    for (const until = Date.now() + 15 * 60000; Date.now() < until;) {
      const sr = await C.handoffSignedResult({ roundId: rid, entryId: h.entry, committee: h.committee, verify: A.verify });
      if (sr.ok) { O.result.signed = { outcome: sr.outcome, score: Number(sr.score), signers: sr.signers.length, final: !!sr.final }; rSay.textContent = "Result signed by " + sr.signers.length + " nodes: " + String(sr.outcome).toLowerCase() + ", " + Number(sr.score).toLocaleString("en-US") + (sr.final ? "." : " (" + sr.needed + " needed) …"); }
      if (sr.ok && sr.final) break;
      await wait(5000);
    }
    showBoard(await boards(seats, rid));
    step("signed", O.result.signed || null);
  }
  if (over) { finish(); return; }
  sheet("intro"); countdown();
  requestAnimationFrame(loop);
}).catch((e) => stop((e && e.message) || String(e)));

paintSound();
addEventListener("resize", () => { try { fit(); } catch (_) { /* not laid out yet */ } });
