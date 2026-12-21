// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6050, from TLC traces of spec/tla/nextblock-round (C2_hoster_stops_mid_run, C5_player_reloads_tab): the hosted shell of Next Block
// loaded a second time for a run that has begun. The whole shell runs here in a sandbox: its own files, a fake network, no Unity.
//   - the hoster of rank 1 is gone and the tab moved to rank 2 (handoffFailover): the shell asks GET /transcript of ONE seat, seats[0] - the
//     rank that is gone - and reads its silence as "no run yet", so ARENA_RESUME is not set and the bridge starts the run again from its join tick
//   - the player reloads the hosted tab: the first load took the handoff out of the address, and nothing brings it back
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { generateKeyPairSync, webcrypto } from 'node:crypto';
import { handoffMake, handoffEncode, handoffDecode } from '../../arena-client/src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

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

function storage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; }

/** One load of /play/<round> at the hoster of `rank`; `gone`: the ranks that answer nothing. Answers the sandbox window once the shell settled. */
async function load({ rank, gone = [], hash, tab }) {
  const asked = [], timers = new Set();
  const location = { origin: seat(rank), host: `seat${rank}.example`, hostname: `seat${rank}.example`, pathname: `/play/${ROUND}`, href: `${seat(rank)}/play/${ROUND}`, hash, assign() {} };
  const history = { replaceState: (_s, _t, to) => { location.pathname = to; location.hash = ''; } };   // the address the browser reloads
  const fetchFake = async (url) => {
    const u = new URL(String(url)); asked.push(`${u.host}${u.pathname}`);
    if (gone.some((r) => u.origin === seat(r))) throw new TypeError('fetch failed');
    if (u.pathname === '/transcript') return new Response(new Uint8Array(0), { status: 200, headers: { 'x-ticks': String(TICKS_HELD) } });
    if (u.pathname === '/entry') return new Response(new Uint8Array([1]), { status: 200 });
    return new Response('{}', { status: 200 });
  };
  const start = Date.now() - 30000;
  const C = { toHex, fromHex, handoffDecode, handoffHosterFetch() {}, handoffReturnUrl: () => '', Client: { at: async () => ({}) },
    decodeEntryContract: () => ({ roundId: fromHex(ROUND), sessionPubkey: PUB, stakeMsat: 100000n, joinTick: 0 }), entryId: () => fromHex(ENTRY),
    roundId: () => fromHex(ROUND), roundCoreHex: () => CORE, fetchGames: async () => ({ games: [{ id: GAME }] }), advertInTransaction: () => null, bondProvider: () => null,
    joinFromQuery: async () => ({ round: { startTimeMs: BigInt(start), entryCloseMs: BigInt(start + 45000) }, nodes: committee.map((c) => c.endpoint), chain: { headers: [], bonds: [] }, advert: null }) };
  const el = (id) => (id === 'nb-files' ? { textContent: JSON.stringify({ core: CORE, paths: {}, build: { frameworkBytes: 1 }, product: {} }) } : { getContext: () => null, focus() {} });
  function XHR() {} XHR.prototype = { open() {}, send() {} };
  function Script() {} Object.defineProperty(Script.prototype, 'src', { configurable: true, get: () => '', set() {} });
  function WS() {} class Url extends URL {} Url.createObjectURL = () => 'blob:x';
  const W = { ARENACLIENT: C, ARENA_CURVE: { verify: () => true }, location, history, sessionStorage: tab, addEventListener() {}, innerWidth: 1, innerHeight: 1, fetch: fetchFake, WebSocket: WS, crypto: webcrypto };
  const every = (f, ms) => { const t = setInterval(f, ms); t.unref(); timers.add(t); return t; };
  runInNewContext(SHELL, { window: W, globalThis: W, document: { getElementById: el, createElement: () => ({ getContext: () => null }) }, location, history, sessionStorage: tab, navigator: {},
    XMLHttpRequest: XHR, HTMLScriptElement: Script, ProgressEvent: class {}, Response, URL: Url, AbortSignal, crypto: webcrypto, atob, btoa, Uint8Array, console: { log() {}, error() {}, warn() {} },
    createUnityInstance: () => new Promise(() => {}), setInterval: every, clearInterval, setTimeout, clearTimeout });
  for (let i = 0; i < 200 && !['handed', 'stopped'].includes(W.NB_HOSTED.state.step); i++) await new Promise((r) => setTimeout(r, 10));
  for (const t of timers) clearInterval(t);
  return { W, step: W.NB_HOSTED.state, asked, hash: location.hash };
}

test('#6050 control: the tab moved from rank 2 to rank 3 with rank 1 up - the run that has begun is resumed', async () => {
  const got = await load({ rank: 3, gone: [2], hash: '#' + handoffEncode(handoffTo(3)), tab: storage() });
  assert.equal(got.step.step, 'handed', JSON.stringify(got.step));
  assert.equal(got.W.ARENA_RESUME && got.W.ARENA_RESUME.entryIdHex, ENTRY);
});

test('#6050 (TLC C2): the hoster of rank 1 is gone mid-run, the tab is at rank 2, five more seats hold the run - it is resumed, not begun again', async () => {
  const got = await load({ rank: 2, gone: [1], hash: '#' + handoffEncode(handoffTo(2)), tab: storage() });
  assert.equal(got.step.step, 'handed', JSON.stringify(got.step));
  console.log(`  asked for the transcript: ${got.asked.filter((x) => x.endsWith('/transcript')).join(', ')}; ticks read ${got.step.ticks}, held by six seats ${TICKS_HELD}`);
  assert.ok(got.W.ARENA_RESUME, 'the shell read one dead seat\'s silence as "no run yet": ARENA_RESUME is not set, so the bridge starts this entry\'s run again from its join tick');
});

test('#6050 (TLC C5): the player reloads the hosted tab during his run - the shell goes on with the round', async () => {
  const tab = storage();
  const first = await load({ rank: 1, hash: '#' + handoffEncode(handoffTo(1)), tab });
  assert.equal(first.step.step, 'handed', JSON.stringify(first.step));
  const again = await load({ rank: 1, hash: first.hash, tab });
  console.log(`  after the reload: ${JSON.stringify(again.step)}`);
  assert.notEqual(again.step.step, 'stopped', `the reloaded tab is not played: ${again.step.why}`);
});
