// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6050, from TLC traces of spec/tla/nextblock-round (C2_hoster_stops_mid_run, C5_player_reloads_tab): the hosted shell of Next Block
// loaded a second time for a run that has begun. The whole shell runs here in a sandbox: its own files, a fake network, no Unity.
//   - the hoster of rank 1 is gone and the tab moved to rank 2 (handoffFailover): the shell asked GET /transcript of ONE seat, seats[0] - the
//     rank that was gone - and read its silence as "no run yet", so ARENA_RESUME was not set and the bridge started the run again from its join tick
//   - the player reloads the hosted tab: the first load took the handoff out of the address, and nothing brought it back
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { generateKeyPairSync, webcrypto, verify } from 'node:crypto';
import { parseInputsRead, inputsReadDigest } from '../../arena-protocol/src/inputs-read.js';
import { createRequire } from 'node:module';
import { handoffMake, handoffEncode, handoffDecode } from '../../arena-client/src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { runTicksForEntry } from '../../arena-protocol/src/contracts.js';
import { catchUpCore } from '../../arena-client/src/client.js';

const SHELL = readFileSync(fileURLToPath(new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url)), 'utf8');
const hx = (n) => n.toString(16).padStart(2, '0').repeat(32);
const ROUND = hx(0xab), ENTRY = hx(0xcd), GAME = hx(0x11), CORE = hx(0x22), TICKS_HELD = 1200;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PKCS8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
const PUB = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const seat = (rank) => `https://seat${rank}.example`;
const committee = [1, 2, 3, 4, 5, 6, 7].map((r) => ({ node: hx(r), endpoint: seat(r) }));
const handoffTo = (rank) => handoffMake({ roundId: ROUND, entryId: ENTRY, gameId: GAME, clientHash: hx(0x33), sessionKeyPkcs8: PKCS8, committee,
  hoster: { node: hx(rank), rank }, expiresMs: Date.now() + 3600000, back: 'https://login.example/' });

function storage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, all: () => new Map(m) }; }
/** navigator.locks of one browser: a name is held until its page is gone. */
function browser() {
  const held = new Set();
  const page = () => { const mine = []; return { gone() { for (const n of mine) held.delete(n); },
    locks: { request: (name, { signal }, f) => new Promise((ok, no) => { (function ask() { if (signal.aborted) { no(new Error('aborted')); return; } if (held.has(name)) { setTimeout(ask, 20); return; } held.add(name); mine.push(name); f(); })(); }) } }; };
  return { page };
}

/**
 * One load of /play/<round> at the hoster of `rank`; `gone`: the ranks that answer nothing (read at each ask), `ticks(rank)`: what a seat holds.
 * Answers the sandbox window once the shell settled, or after `waitMs`.
 */
async function load({ rank, gone = [], hash, tab, page = browser().page(), ticks = () => TICKS_HELD, joinTick = 0, startedMs = 30000, prices = null, waitMs = 9000 }) {
  const asked = [], timers = new Set();
  const location = { origin: seat(rank), host: `seat${rank}.example`, hostname: `seat${rank}.example`, pathname: `/play/${ROUND}`, href: `${seat(rank)}/play/${ROUND}`, hash, assign() {} };
  const history = { replaceState: (_s, _t, to) => { location.pathname = to; location.hash = ''; } };   // the address the browser reloads
  const fetchFake = async (url, init) => {
    const u = new URL(String(url)); asked.push(`${u.host}${u.pathname}`);
    if (gone.some((r) => u.origin === seat(r))) throw new TypeError('fetch failed');
    const at = Number(/seat(\d)/.exec(u.host)[1]);
    // THE SEAT'S REAL DOOR (server.js inputsReadRefusal, kanban #4093): how far an entry is, is said to its own session key's signed read only
    if (u.pathname === '/transcript') {
      const q = parseInputsRead(((init && init.headers) || {})['x-arena-inputs-read']);
      if (!q || q.signer !== toHex(PUB) || Math.abs(Date.now() - q.atMs) > 300000 || !verify(null, inputsReadDigest(fromHex(ROUND), fromHex(ENTRY), q.atMs), publicKey, Buffer.from(q.signature, 'hex'))) return new Response('sign the read', { status: 403 });
      return new Response(new Uint8Array(0), { status: 200, headers: { 'x-ticks': String(ticks(at)) } });
    }
    if (u.pathname === '/entry') return new Response(new Uint8Array([1]), { status: 200 });
    if (u.pathname === '/census') return new Response(JSON.stringify({ entries: committee.map((c) => ({ transaction: c.node, branch: [], position: 0 })) }), { status: 200 });
    return new Response('{}', { status: 200 });
  };
  const start = Date.now() - startedMs;
  const C = { toHex, fromHex, handoffDecode, handoffEncode, handoffHosterFetch() {}, handoffReturnUrl: () => '', Client: { at: async () => ({}) }, sharesNeededFor: () => 5, runTicksForEntry, catchUpCore,
    roundEndMs: () => BigInt(start + 157000),
    decodeEntryContract: () => ({ roundId: fromHex(ROUND), sessionPubkey: PUB, stakeMsat: 100000n, joinTick }), entryId: () => fromHex(ENTRY),
    roundId: () => fromHex(ROUND), roundCoreHex: () => CORE, fetchGames: async () => ({ games: [{ id: GAME }] }), advertInTransaction: (t) => ({ nodePubkey: t }), bondProvider: (tag) => ({ tag }),
    joinFromQuery: async () => ({ round: { startTimeMs: BigInt(start), entryCloseMs: BigInt(start + 45000), blockTicks: 4920 }, nodes: committee.map((c) => c.endpoint), chain: { headers: [], bonds: [] }, advert: null }) };
  const el = (id) => (id === 'nb-files' ? { textContent: JSON.stringify({ core: CORE, paths: {}, build: { frameworkBytes: 1 }, product: {} }) } : { getContext: () => null, focus() {} });
  function XHR() {} XHR.prototype = { open() {}, send() {} };
  function Script() {} Object.defineProperty(Script.prototype, 'src', { configurable: true, get: () => '', set() {} });
  function WS() {} class Url extends URL {} Url.createObjectURL = () => 'blob:x';
  const W = { ARENACLIENT: C, ARENA_CURVE: { verify: () => true }, location, history, sessionStorage: tab, addEventListener() {}, innerWidth: 1, innerHeight: 1, fetch: fetchFake, WebSocket: WS, crypto: webcrypto, ...(prices ? { ARENA_PRICES: prices } : {}) };
  const every = (f, ms) => { const t = setInterval(f, ms); t.unref(); timers.add(t); return t; };
  runInNewContext(SHELL, { window: W, globalThis: W, document: { getElementById: el, createElement: () => ({ getContext: () => null }), referrer: '' }, location, history, sessionStorage: tab, navigator: page ? { locks: page.locks } : {},
    XMLHttpRequest: XHR, HTMLScriptElement: Script, ProgressEvent: class {}, Response, URL: Url, AbortSignal, AbortController, crypto: webcrypto, atob, btoa, Uint8Array, TextEncoder, TextDecoder, console: { log() {}, error() {}, warn() {} },
    createUnityInstance: () => new Promise(() => {}), performance, setInterval: every, clearInterval, setTimeout, clearTimeout });
  for (const until = Date.now() + waitMs; Date.now() < until && !['handed', 'stopped'].includes(W.NB_HOSTED.state.step);) await new Promise((r) => setTimeout(r, 10));
  for (const t of timers) clearInterval(t);
  return { W, step: W.NB_HOSTED.state, asked, hash: location.hash, page };
}
const to = (rank) => '#' + handoffEncode(handoffTo(rank));

test('#6050 control: the tab moved from rank 2 to rank 3 with rank 1 up - the run that has begun is resumed', async () => {
  const got = await load({ rank: 3, gone: [2], hash: to(3), tab: storage() });
  assert.equal(got.step.step, 'handed', JSON.stringify(got.step));
  assert.equal(got.W.ARENA_RESUME && got.W.ARENA_RESUME.entryIdHex, ENTRY);
});

test('#6050 (TLC C2): the hoster of rank 1 is gone mid-run, the tab is at rank 2, five more seats hold the run - it is resumed, not begun again', async () => {
  const got = await load({ rank: 2, gone: [1], hash: to(2), tab: storage(), ticks: (r) => (r === 5 ? TICKS_HELD + 6 : TICKS_HELD) });
  assert.equal(got.step.step, 'handed', JSON.stringify(got.step));
  assert.ok(got.W.ARENA_RESUME, 'the shell read one dead seat\'s silence as "no run yet": ARENA_RESUME is not set, so the bridge starts this entry\'s run again from its join tick');
  assert.equal(got.step.ticks, TICKS_HELD + 6, 'the furthest run any seat holds');
  assert.equal(got.W.ARENA_NODES[0], seat(5), 'the seat that holds the most is read first'); assert.equal(got.W.ARENA_NODES[6], seat(1), 'the seat that is gone last');
  assert.equal(got.W.ARENA_CHAIN.bonds.length, 5, 'five seats to go on with when some are gone (kanban #6074)'); assert.ok(!got.W.ARENA_CHAIN.bonds.some((b) => b.tag.startsWith(seat(1))), 'the seat that is gone is not the session\'s home seat');
});

test('#6050: too few seats answer - nothing begins; once enough do, the run they hold is resumed', async () => {
  const gone = [1, 2, 3];
  setTimeout(() => { gone.length = 1; }, 1500);
  const first = load({ rank: 4, gone, hash: to(4), tab: storage() });
  const got = await first;
  assert.equal(got.step.step, 'handed'); assert.ok(got.W.ARENA_RESUME);
  assert.ok(got.asked.filter((x) => x === 'seat4.example/transcript').length >= 2, 'asked again');
  const off = [1, 2, 3], never = await load({ rank: 4, gone: off, hash: to(4), tab: storage(), ticks: () => 0, waitMs: 2500 });
  assert.equal(never.step.step, 'reading', 'four of seven that hold nothing do not say that no run had begun'); assert.equal(never.W.ARENA_CHAIN, undefined, 'the bridge has no session to open');
  off.length = 0;   // let it end
});

test('#6050: a run no seat holds is begun as before', async () => {
  const got = await load({ rank: 1, gone: [7], hash: to(1), tab: storage(), ticks: () => 0 });
  assert.equal(got.step.step, 'handed'); assert.equal(got.W.ARENA_RESUME, undefined); assert.deepEqual([...got.W.ARENA_NODES].slice(0, 6), committee.slice(0, 6).map((c) => c.endpoint), 'the order of the ranks');
});

test('#6050 (TLC C5): the player reloads the hosted tab during his run - the shell goes on with the round', async () => {
  const tab = storage(), b = browser();
  const first = await load({ rank: 1, hash: to(1), tab, page: b.page() });
  assert.equal(first.step.step, 'handed', JSON.stringify(first.step));
  assert.equal([...tab.all()].filter(([, v]) => v.includes(PKCS8)).map(([k]) => k).join(), 'arena.session.key.' + ROUND, 'the session key lies only where the bridge already kept it');
  assert.equal(first.hash, '', 'and not in the address');
  first.page.gone();
  const again = await load({ rank: 1, hash: first.hash, tab, page: b.page() });
  assert.notEqual(again.step.step, 'stopped', `the reloaded tab is not played: ${again.step.why}`);
  assert.equal(again.step.step, 'handed'); assert.ok(again.W.ARENA_RESUME);
  // the run over: the tab's handoff is gone, and the reloaded tab says so
  again.W.ARENA_RUN_OVER('FINISHED'); again.page.gone();
  const after = await load({ rank: 1, hash: '', tab, page: b.page() });
  assert.equal(after.step.step, 'stopped');
});

test('#6050: a duplicated tab does not play the same entry a second time, and a round that is over is not taken back', async () => {
  const tab = storage(), b = browser();
  const first = await load({ rank: 1, hash: to(1), tab, page: b.page() });
  assert.equal(first.step.step, 'handed');
  const copy = await load({ rank: 1, hash: '', tab, page: b.page() });
  assert.equal(copy.step.step, 'stopped'); assert.match(copy.step.why, /open in another tab/);
  const late = await load({ rank: 1, hash: '', tab, page: browser().page(), startedMs: 200000 });
  assert.equal(late.step.step, 'stopped'); assert.match(late.step.why, /round is over/);
  const old = await load({ rank: 1, hash: '', tab, page: null });
  assert.equal(old.step.step, 'stopped', 'a browser that cannot hold one tab to a run takes nothing back');
});

test('#6050: the core of a resumed run stands where the seats\' replay stands - its prices applied, its run length the late joiner\'s', async () => {
  const core = createRequire(import.meta.url)('../../nextblock/dist/blwp-core.js'), J = 600, N = 900;
  // the real prices.js around the round's core, its feed on
  const P = {}; runInNewContext(readFileSync(fileURLToPath(new URL('../../../tools/hosted-nextblock/prices.js', import.meta.url)), 'utf8'), { window: P, setInterval: () => 0, clearInterval() {}, fetch: async () => { throw new Error('none'); }, AbortSignal, console });
  const wrapped = { ...core }; P.ARENA_PRICES.wrap(wrapped); P.ARENA_PRICES.heard = true; P.ARENA_PRICES.active = true;
  const ticks = Array.from({ length: N }, (_, i) => [45875, i % 200 < 100 ? 6000 : -6000, 0, 0, 0]);
  const samples = [[J + 300, 6400000], [J + 600, 7100000]];
  const t = { batches: [{ firstTick: J, ticks, liquidations: [], loads: [], samples, tapes: [] }] };
  const seatSt = core.init(7, { runTicks: runTicksForEntry(J, 4920) });
  ticks.forEach((w, i) => { const s = samples.find(([a]) => a === J + i); if (s) core.submitSample(seatSt, s[1]); core.step(seatSt, ...w); });
  const got = await load({ rank: 1, hash: to(1), tab: storage(), joinTick: J, prices: Object.assign(P.ARENA_PRICES, { watch() {} }) });
  const st = wrapped.init(7, { runTicks: 4920 });                                  // as the bridge starts a resumed run
  const at = got.W.ARENACLIENT.catchUpCore(wrapped, st, t);
  assert.equal(at, J + N); assert.equal(toHex(core.hash(st) instanceof Uint8Array ? core.hash(st) : new TextEncoder().encode(String(core.hash(st)))), toHex(core.hash(seatSt) instanceof Uint8Array ? core.hash(seatSt) : new TextEncoder().encode(String(core.hash(seatSt)))), 'the same state');
  assert.equal(st.runTicks, 4920 - J); assert.equal(P.ARENA_PRICES.active, true, 'the feed goes on as it was');
  const before = wrapped.init(7, { runTicks: 4920 }); catchUpCore(wrapped, before, t);
  assert.notEqual(String(core.hash(before)), String(core.hash(seatSt)), 'control: without the shell\'s catch-up the samples are held back and the state is another');
  assert.equal(got.W.ARENACLIENT.catchUpCore(wrapped, wrapped.init(7, { runTicks: 4920 }), { batches: [] }), J, 'nothing held yet: the join tick');
});

test('#6050 runBegunOf: what counts as an answer, and how many are needed', () => {
  const W = {}; runInNewContext(SHELL, { window: W, URL, btoa, globalThis: W });
  const said = (list) => list.map((t, i) => ({ node: hx(i + 1), at: seat(i + 1), first: true, ticks: t }));
  const of = (list, r = 5) => { const x = W.NB_HOSTED.runBegunOf(said(list), r); return [x.need, x.heard, x.known, x.begun, x.ticks]; };
  assert.deepEqual(of([null, 5, 5, 5, 5, 5, 6]), [5, 6, true, true, 6]);
  assert.deepEqual(of([null, null, null, 0, 0, 0, 0]), [5, 4, false, false, 0]);
  assert.deepEqual(of([null, null, 0, 0, 0, 0, 0]), [5, 5, true, false, 0]);
  assert.deepEqual(of([0, 0], 2), [2, 2, true, false, 0]);
  assert.equal(W.NB_HOSTED.runBegunOf([...said([0, 0, 0, 0]), { node: hx(1), at: 'https://b.example', first: false, ticks: 0 }], 5).heard, 4, 'a second door of a node is no second node');
});
