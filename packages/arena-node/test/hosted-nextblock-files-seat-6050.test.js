// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6050 / #6029, found while modelling v15 (spec/tla/nextblock-round): the lobby names the seat it loaded the big files from in the play page's address
// (/play/<round>?files=<seat>#<handoff>), and the shell takes the handoff out of the address (history.replaceState to the bare path) before it reads
// that name - so the name is gone, on the first load, after a failover and after a reload, and ~24 MB are loaded again from the hoster, after the stake.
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
async function load({ search = '', referrer = '', rank, gone = [], hash, tab, page = browser().page(), ticks = () => TICKS_HELD, joinTick = 0, startedMs = 30000, prices = null, waitMs = 9000 }) {
  const asked = [], timers = new Set();
  const location = { origin: seat(rank), host: `seat${rank}.example`, hostname: `seat${rank}.example`, pathname: `/play/${ROUND}`, search, hash, assign() {}, get href() { return this.origin + this.pathname + this.search + this.hash; } };
  const history = { replaceState: (_s, _t, to) => { const u = new URL(to, location.origin); location.pathname = u.pathname; location.search = u.search; location.hash = u.hash; } };   // the address the browser reloads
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
  runInNewContext(SHELL, { window: W, globalThis: W, document: { getElementById: el, createElement: () => ({ getContext: () => null }), referrer }, location, history, sessionStorage: tab, navigator: page ? { locks: page.locks } : {},
    XMLHttpRequest: XHR, HTMLScriptElement: Script, ProgressEvent: class {}, Response, URL: Url, AbortSignal, AbortController, crypto: webcrypto, atob, btoa, Uint8Array, TextEncoder, console: { log() {}, error() {}, warn() {} },
    createUnityInstance: () => new Promise(() => {}), performance, setInterval: every, clearInterval, setTimeout, clearTimeout });
  for (const until = Date.now() + waitMs; Date.now() < until && !['handed', 'stopped'].includes(W.NB_HOSTED.state.step);) await new Promise((r) => setTimeout(r, 10));
  for (const t of timers) clearInterval(t);
  return { W, step: W.NB_HOSTED.state, asked, hash: location.hash, search: location.search, page };
}
const to = (rank) => '#' + handoffEncode(handoffTo(rank));

const BIG = '/asset/' + hx(0x44);
/** The seats a big file is asked of, in order, by a play page at `rank`. */
async function askedFor(o) {
  const got = await load({ tab: storage(), ...o });
  assert.equal(got.step.step, 'handed', JSON.stringify(got.step));
  got.asked.length = 0;
  await got.W.fetch(BIG).catch(() => {});
  return { got, from: got.asked.filter((x) => x.endsWith(BIG)).map((x) => x.split('/')[0]) };
}

test('#6029: the play page asks the seat the lobby names in ?files= first', async () => {
  const { from } = await askedFor({ rank: 1, search: '?files=' + encodeURIComponent(seat(3)), referrer: 'https://lobby.example/', hash: to(1) });
  console.log(`  the big file is asked of: ${from.join(', then ')}`);
  assert.equal(from[0], 'seat3.example', 'the lobby loaded it from seat 3; asked elsewhere it is no cache hit and is loaded again after the stake');
});

test('#6029: and still does after the player reloads the tab', async () => {
  const tab = storage(), b = browser(), search = '?files=' + encodeURIComponent(seat(3));
  const first = await load({ rank: 1, search, referrer: 'https://lobby.example/', hash: to(1), tab, page: b.page() });
  assert.equal(first.step.step, 'handed'); first.page.gone();
  const { from } = await askedFor({ rank: 1, search: first.search, referrer: 'https://lobby.example/', hash: first.hash, tab, page: b.page() });
  assert.equal(from[0], 'seat3.example', `asked of ${from.join(', then ')}`);
});
