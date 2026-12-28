// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6084: ORANGE PILL RUN'S SEVEN SEATS for its tests - the built game script (tools/hosted-games/opr.js) in a page of its own over seven seats' real stores
// (round.js: the doors, the chain, the receipts), its clock SPEED times as fast. OPR_SCRIPT names another build of the script (to see a check red).
// THE CLOCK IS A STAND-IN (kanban #3919): seats, pages and the test's own waits run on one clock that moves only when nothing else is left to do, to the next thing
// that is due. No time any of them sees depends on how fast or how loaded the machine is: what takes the page a second to compute takes none of the round's time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { entryId, encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { isSignedBatchFrame } from '../../arena-protocol/src/batch.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { identityAtDigest } from '../../arena-protocol/src/identity-proof.js';
import { manifestBodyId } from '../../arena-protocol/src/manifest.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { scriptsOf } from '../../../tools/hosted-games/client.mjs';
import { dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const ROOT = new URL('../../../', import.meta.url).pathname, SPEED = 6, DAY0 = 1796083200000;
const SRC = readFileSync(ROOT + (process.env.OPR_SCRIPT || 'tools/hosted-games/opr.js'), 'utf8');
const LIB = createRequire(import.meta.url)(ROOT + scriptsOf('orange-pill-run').find((s) => s.key === 'client').path);   // the library the built client loads
const DAY = JSON.parse(readFileSync(ROOT + 'packages/orange-pill-run/test/fixtures/prototype-day.json', 'utf8'));
// the game as its manifest has it, but for a run of 30 s instead of 180 s (a run nobody ends early is played to its last tick)
const RUN = 1800, DEV = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const BODY = (() => { const b = oprBody(new Uint8Array(createPublicKey(DEV).export({ type: 'spki', format: 'der' }).subarray(-32))); return { ...b, duty: b.duty.map((x) => ({ ...x, runTicks: RUN })) }; })();
const GAME = { ...BODY, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(BODY)), DEV)) };
// the seats' addresses as the hosted part makes them of the handoff (hosted.js, its pure parts); seats 6 and 7 stand behind one host, each at its own path
const HOSTED = (() => { const W = {}; new Function('window', 'globalThis', 'document', readFileSync(ROOT + scriptsOf('orange-pill-run').find((s) => s.key === 'hosted').path, 'utf8'))(W, W, undefined); return W.ARENA_HOSTED; })();
const door0 = (n) => (n < 6 ? `wss://seat${n}.example` : `wss://shared.example/seat${n}`), seatIn = (u) => { const m = /\/\/(?:seat([1-5])\.example|shared\.example\/seat([67]))(?=\/|$)/.exec(u); return m ? Number(m[1] || m[2]) : 0; };
const b32 = (n) => new Uint8Array(32).fill(n);
// the stand-in clock: `t` in ms of the round's time; what is due next runs first (of equal times the first set), one thing per turn of the event loop, so every
// promise it woke has run before the next
const CLOCK = { t: 0, n: 0, due: new Map(), on: false };
const turn = () => {
  let id, x; for (const [k, v] of CLOCK.due) if (!x || v.t < x.t) { id = k; x = v; }
  if (!x) { CLOCK.on = false; return; }
  CLOCK.due.delete(id); CLOCK.t = x.t; setImmediate(turn); x.f();
};
/** `f` in `ms` of the round's time (never sooner than a ms of SPEED's scale: a loop of zeros must not stand the clock still). -> what `cancel` takes. */
const later = (f, ms = 0) => { const id = ++CLOCK.n; CLOCK.due.set(id, { t: CLOCK.t + Math.max(SPEED, ms || 0), f }); if (!CLOCK.on) { CLOCK.on = true; setImmediate(turn); } return id; };
const cancel = (id) => { CLOCK.due.delete(id); };
/** As setInterval. -> the function that ends it. */
const every = (f, ms) => { let id; const go = () => { id = later(go, ms); f(); }; id = later(go, ms); return () => cancel(id); };
// a test's own waits are said in ms of a clock SPEED times slower than the round's
const sleep = (ms) => new Promise((r) => later(r, ms * SPEED));
const until = async (f, ms, what) => { for (const t0 = CLOCK.t; !f();) { if (CLOCK.t - t0 > ms * SPEED) throw new Error('not in time: ' + what); await sleep(10); } };

/** Seven seats that hold one player's entry; `leadMs` from now (the round's clock) to its join tick. `dead` seat number -> 'proxy' | 'refused' | 'silent'. */
function world({ leadMs = 12000, entryAt = 7, levelAt = 7 } = {}) {
  const r0 = CLOCK.t, now = () => DAY0 + 700000 + (CLOCK.t - r0);
  const rounds = [1, 2, 3, 4, 5, 6, 7].map(() => { const r = new Round(openStore(), now, { plugins: [oprRegistration(GAME)] }); r.dayGate = () => ({ ok: true }); return r; });
  const contract = dayContract({ manifest: GAME, blockTicks: RUN, protocolVersion: 42, nodes: rounds.map((r) => r.identity.pubkey) }), rid = rounds.map((r) => r.open(contract))[0], ridHex = toHex(rid);
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session), sk = schnorr.utils.randomSecretKey();
  const join = ticksGone(DAY0, BigInt(Math.round(now() + leadMs)));
  const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(sk), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: join, worldSecret: b32(0),
    vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n },
    claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  const eid = entryId(e), proof = new Uint8Array(128); proof.set(ed25519.sign(entryProofDigest(eid), session), 0); proof.set(schnorr.sign(dayEntryPlayerDigest(eid), sk), 64);
  for (const r of rounds.slice(0, entryAt)) r.enter(e, { proof, accepted: leadMs < 0 });   // a join tick already past: as a seat takes it from another
  const w = { now, rounds, contract, rid, ridHex, eid, eidHex: toHex(eid), session, pub, join, dead: {}, asks: [], pages: [], levelAt };
  const seed = CORE.levelSeed(DAY.candles, ridHex).seed;
  const cents = DAY.candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  w.held = (n) => rounds[n - 1].handOver(rid, eid).ticks;
  w.marks = (n) => rounds[n - 1].db.prepare('SELECT COUNT(*) n FROM checkpoints').get().n;
  w.twice = () => rounds.reduce((k, r) => k + r.db.prepare('SELECT COUNT(*) n FROM equivocations').get().n + r.db.prepare('SELECT COUNT(*) n FROM offered_marks').get().n, 0);
  const door = (n, u, init) => {
    const r = rounds[n - 1];
    if (u.pathname === '/entry' && init && init.method === 'POST') { try { r.enter(decodeEntryContract(new Uint8Array(init.body)), { proof: Buffer.from(init.headers['x-arena-entry-proof'], 'hex') }); return new Response('ok', { status: 201 }); } catch (x) { return new Response(x.message, { status: 409 }); } }
    // the proof is read only by a page of this seat's own address (the header is not named for others)
    if (u.pathname === '/entry' && w.noEntry) return new Response('no such entry', { status: 404 });
    if (u.pathname === '/entry') return r.entry(eid) ? new Response(encodeEntryContract(e), { headers: init && init.own ? { 'x-arena-entry-proof': toHex(proof) } : {} }) : new Response('no such entry', { status: 404 });
    // the seat's time, signed by its node key over the asker's nonce and the address asked (server.js GET /identity, kanban #5212)
    if (u.pathname === '/identity') {
      if (init && init.failsTime) return new Response('busy', { status: 503 });
      const nonce = u.searchParams.get('nonce'), url = u.searchParams.get('url'), time = Math.floor(now() / 1000);
      if (!nonce || !url) return new Response('no', { status: 400 });
      return new Response(JSON.stringify({ node: toHex(r.identity.pubkey), url, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), url, time), r.identity.secret)) }));
    }
    if (u.pathname === '/transcript' && w.deaf) return new Response('busy', { status: 503 });
    if (u.pathname === '/day-board' && n > w.levelAt) return new Response('this seat holds no level of that day yet', { status: 409 });
    if (u.pathname === '/day-board') { const o = w.outcome, as = (w.names || {})[n];   // `names`: a lying seat names another's key over a level of its own
      return new Response(JSON.stringify({ node: toHex((as ? rounds[as - 1] : r).identity.pubkey), day: { attempts: 5, runTicks: RUN }, level: { seed, levelHash: as ? 'bb' : 'ab', candles: cents },
      runs: o ? [{ entryId: w.eidHex, outcome: o.outcome, score: o.score }] : [], boards: { players: [], automated: [] } })); }
    if (u.pathname === '/transcript') { if (!r.entry(eid) || !new Headers(init && init.headers).get('x-arena-inputs-read')) return new Response('sign the read', { status: 403 }); return new Response(r.handOver(rid, eid).bytes); }
    if (u.pathname === '/batch-signatures') return new Response(r.batchSignatures(rid, eid));
    return new Response('no', { status: 404 });
  };
  /** One load of the page at seat `at`'s address with `tab` its storage. */
  w.load = ({ at = 1, tab = new Map(), press = 0, unread = null, skew = 0, timeFails = 0 } = {}) => {
    const p = { gone: false, steps: [], said: [], listeners: {}, backs: 0 }, alive = (f) => (...a) => { if (!p.gone) f(...a); };
    const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
      { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
        set: (o, k, v) => { o[k] = v; if (k === 'textContent' && v) p.said.push(id + ': ' + v); return true; } });
    const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: { classList: { add() {}, remove() {} } } };
    class VDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now() + skew); } static now() { return now() + skew; } }   // the device's clock: `skew` ms off the seats'
    const fetchOf = (url, init) => new Promise((ok, no) => {
      const own = `https://seat${at}.example`, u = new URL(url, own), n = seatIn(u.href), d = w.dead[n]; if (n > 5) Object.defineProperty(u, 'pathname', { value: u.pathname.replace(/^\/seat\d/, '') });
      if (!n) { p.bare = (p.bare || 0) + 1; no(new TypeError('no such node: ' + url)); return; } w.asks.push([n, u.pathname, now()]);
      if (init && init.signal) init.signal.addEventListener('abort', () => no(new Error('timed out')), { once: true });
      if (d === 'silent') return;
      const failsTime = u.pathname === '/identity' && (p.timeAsked = p.timeAsked || {}, (p.timeAsked[n] = (p.timeAsked[n] || 0) + 1) <= timeFails);   // the first `timeFails` asks of each seat get no time
      later(() => { if (d === 'refused') no(new TypeError('Failed to fetch')); else if (d === 'proxy') ok(new Response('<html>bad gateway</html>', { status: 502 })); else { try { ok(door(n, u, { ...init, failsTime, own: u.origin === own })); } catch (x) { ok(new Response(x.message, { status: 500 })); } } }, 4 * SPEED);
    });
    class WS { constructor(u) { this.n = seatIn(u); if (!this.n) { p.bare = (p.bare || 0) + 1; later(() => this.onerror && this.onerror(), 2 * SPEED); return; } const d = w.dead[this.n]; if (d === 'silent') return; later(alive(() => { if (d) { if (this.onerror) this.onerror(); } else if (this.onopen) this.onopen(); }), 2 * SPEED); }
      send(b) { later(alive(() => { const d = w.dead[this.n]; if (d) { if (d !== 'silent' && this.onclose) this.onclose(); return; }
        const r = rounds[this.n - 1]; let a; try { const m = new Uint8Array(b); a = isSignedBatchFrame(m) ? String(r.signedBatch(m)) : r.checkpoint(m).slice().buffer; } catch (x) { a = 'error ' + x.message; p.refused = p.refused || a; }
        if (this.onmessage) this.onmessage({ data: a }); }), 2 * SPEED); }
      close() {} }
    const store = { getItem: (k) => (tab.has(k) ? tab.get(k) : null), setItem: (k, v) => { tab.set(k, String(v)); }, removeItem: (k) => { tab.delete(k); }, key: (i) => [...tab.keys()][i] ?? null, get length() { return tab.size; } };
    const W = { document: doc, addEventListener: (t, f) => { (p.listeners[t] ||= []).push(f); }, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
      requestAnimationFrame: (f) => later(alive(() => f(now())), 8 * SPEED), setTimeout: (f, ms = 0) => later(alive(f), ms), clearTimeout: cancel, console: { log() {}, error() {} }, fetch: fetchOf, WebSocket: WS,
      Response, Headers, URL, performance: { now: () => now() }, AbortSignal: { timeout: (ms) => { const a = new AbortController(); later(() => a.abort(new DOMException('timed out', 'TimeoutError')), ms); return a.signal; } }, TextEncoder, TextDecoder, Uint8Array, Promise, Math, Date: VDate, JSON, BigInt,
      crypto: { subtle: { sign: async (_a, _k, m) => ed25519.sign(new Uint8Array(m), session), importKey: async (_f, k) => k, verify: async (_a, k, s, m) => ed25519.verify(new Uint8Array(s), new Uint8Array(m), new Uint8Array(k)) } },
      location: { host: `seat${at}.example`, pathname: '/play/' + ridHex, hash: '' }, localStorage: null, sessionStorage: store, ARENACLIENT: LIB };
    const handoff = { round: ridHex, entry: w.eidHex, hoster: toHex(rounds[at - 1].identity.pubkey), rank: at, committee: rounds.map((r, i) => ({ node: toHex(r.identity.pubkey), endpoint: door0(i + 1) })) }, seats = HOSTED.seatsOf(handoff); p.seats = seats;
    // the seats' time as the hosted part takes it (hosted.js clockOfSeats, kanban #6901), over this page's own fetch and Date
    const clock = HOSTED.clockOfSeats ? HOSTED.clockOfSeats(VDate, handoff, LIB, { fetch: fetchOf, random: (a) => globalThis.crypto.getRandomValues(a), count: () => now(), verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, log: () => {},
      later: (f, ms) => { later(alive(f), ms); }, begun: () => p.steps.some((x) => !!HOSTED.beganBy && HOSTED.beganBy(x[0], x[1])) }) : { ready: Promise.resolve() };
    W.ARENA_HOSTED = { ready: clock.ready, seatTimeBy: (late) => (HOSTED.beforeLate ? HOSTED.beforeLate(clock, late) : Promise.resolve()), handoff, httpOf: HOSTED.httpOf, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, seats, round: contract, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {}, back() { p.backs++; },
      step: (s, x) => { p.steps.push([s, x, now()]);
        if (s === 'running' && press) { let on = true; const from = now(), t = every(() => { if (p.gone || p.O().local || now() - from > press) { t(); return; } for (const f of p.listeners[on ? 'keydown' : 'keyup'] || []) f({ code: 'Space', preventDefault() {} }); on = !on; }, 70 * SPEED); } } };
    // the round could not be read (hosted.js's own promise fails), the guard beside it
    if (unread) { W.ARENA_HOSTED.ready = Promise.reject(new Error(unread)); W.ARENA_OPR_GUARD = { up() {}, leaving: () => false, startOver: async (why) => { (p.again ||= []).push(why); return { ok: true }; } }; }
    W.window = W; W.globalThis = W;
    p.el = (id) => doc.getElementById(id); p.O = () => W.ARENA_OPR_HOSTED || {}; p.did = (s) => p.steps.find((x) => x[0] === s); p.close = () => { p.gone = true; };
    p.done = () => p.O().stopped || (p.O().result && p.O().result.receipts != null);
    // the seats' own replay, as the board says it, is the page's (not what is tested here)
    p.watch = every(() => { if (p.O().local) w.outcome = p.O().local; }, 20 * SPEED); w.pages.push(p);
    runInNewContext(SRC, W);
    return p;
  };
  w.end = () => { for (const p of w.pages) { p.gone = true; p.watch(); } };
  return w;
}
const finished = async (p, what) => { await until(p.done, 60000, what); assert.equal(p.O().stopped, undefined, `stopped: ${p.O().stopped}`); };

export { ROOT, SPEED, CLOCK, world, later, cancel, until, sleep, finished };
