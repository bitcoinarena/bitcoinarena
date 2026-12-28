// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4902 (live 2026-12-14 08:51Z, Next Block v12 hosted at seat5, a free round): "Not played: the seats refused the session: a hosted
// client asks nobody outside the round (seat-host.tail0000aa.ts.net)". The bridge's session opens through Client.at, which proves a committee
// member's bond and reaches the member at the endpoint its advertisement names. Node 5549ca25 is reached at seat5.testnet.bitcoinarena.io (the
// handoff's committee) and advertises https://seat-host.tail0000aa.ts.net/guardian-5 - so the shell (#4009: nobody outside the round) refused the
// session's own POST /round to a seat of the round. The door Client.at proved is inside, path kept; the other nodes behind that host, and every
// real outsider, stay outside.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SRC = readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8');
const PLAY = 'https://seat5.example.org/play/' + 'ab'.repeat(32);
const DOOR = 'https://funnel.example.net/guardian-5';

test('#4902 the pure parts: a proven door with a path is inside for its own path only', () => {
  const W = {};
  runInNewContext(SRC, { window: W, URL, btoa, globalThis: W });
  const N = W.NB_HOSTED;
  assert.equal(typeof N.admitProven, 'function', 'the shell admits the door Client.at proved');
  const inside = ['https://seat5.example.org', 'https://seat1.example.org'];
  assert.equal(N.outsideOf(DOOR + '/round', PLAY, inside).kind, 'none', 'before the proof, that address is outside');
  assert.equal(N.admitProven(inside, 'wss://funnel.example.net/guardian-5/'), DOOR);
  assert.equal(N.admitProven(inside, DOOR), null, 'once');
  assert.equal(N.admitProven(inside, 'https://seat1.example.org'), null, 'a seat already inside is not added again');
  for (const u of [DOOR + '/round', DOOR + '/entry', 'wss://funnel.example.net/guardian-5/ws', DOOR]) assert.equal(N.outsideOf(u, PLAY, inside), null, u);
  for (const u of ['https://funnel.example.net/t3-5/round', 'https://funnel.example.net/guardian-50/round', 'https://funnel.example.net/', 'https://mempool.space/api/v1/fees/recommended'])
    assert.notEqual(N.outsideOf(u, PLAY, inside), null, u + ' stays outside');
});

// THE PAGE PART, RUN: the shell as the play page runs it, with the browser's parts stubbed - Client.at answers a client whose base is the
// member's advertised door, and the session's first ask (POST <base>/round) must reach the network, not be refused as outside
function page() {
  const asked = [];
  const realFetch = (input) => { asked.push(String((input && input.url) || input)); return Promise.resolve({ ok: false, status: 404, headers: { get: () => null } }); };
  const handoff = { round: 'ab'.repeat(32), entry: 'cd'.repeat(32), hoster: '55'.repeat(32), rank: 1, session: '00',
    committee: [{ node: '55'.repeat(32), endpoint: 'https://seat5.example.org' }, { node: '11'.repeat(32), endpoint: 'https://seat1.example.org' }] };
  const el = () => ({ textContent: '', className: '', getContext: () => null, focus() {}, width: 0, height: 0 });
  const doc = { getElementById: (id) => (id === 'nb-files' ? { textContent: JSON.stringify({ paths: {}, build: {}, product: {}, core: '00' }) } : el()), createElement: el };
  function XHR() {} XHR.prototype.open = function () {}; XHR.prototype.send = function () {};
  function Script() {} Object.defineProperty(Script.prototype, 'src', { configurable: true, enumerable: true, get() { return ''; }, set() {} });
  function WS() {}
  const C = {
    handoffDecode: () => ({ ok: true, handoff: handoff }),
    Client: { at: async (discovery) => ({ base: DOOR, nodes: discovery.nodes }) },
    fromHex: () => new Uint8Array(0), fetchGames: () => new Promise(() => {}), joinFromQuery: () => new Promise(() => {}),
  };
  const W = { ARENACLIENT: C, fetch: realFetch, WebSocket: WS, devicePixelRatio: 1, innerWidth: 100, innerHeight: 100, addEventListener() {} };
  W.window = W;
  class SURL extends URL { static createObjectURL() { return 'blob:x'; } }   // the shell replaces createObjectURL: its own class, not the test's URL
  const sandbox = { window: W, globalThis: W, URL: SURL,
    btoa, atob, console: { log() {}, error() {}, warn() {} }, document: doc, location: { hash: '#h', href: PLAY, origin: 'https://seat5.example.org', host: 'seat5.example.org', pathname: new URL(PLAY).pathname },
    history: { replaceState() {} }, XMLHttpRequest: XHR, ProgressEvent: function () {}, navigator: {}, HTMLScriptElement: Script, AbortSignal: { timeout: () => undefined },
    crypto: { subtle: { importKey: () => new Promise(() => {}) } }, sessionStorage: { setItem() {} }, setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, setInterval: (f, ms) => setInterval(f, ms).unref(), clearInterval, Promise, performance,
    createUnityInstance: () => new Promise(() => {}), Response: function () {} };
  runInNewContext(SRC, sandbox);
  return { W, C, asked };
}

test('#4902 the page: the session Client.at opened at a member\'s advertised door reaches it; a real outsider is still answered in the page', async () => {
  const { W, C, asked: all } = page();
  const asked = { get length() { return all.filter((u) => /funnel|example\.org\/x/.test(u)).length; } };   // the shell's own seat reads (/entry) aside
  assert.equal(W.NB_HOSTED.state.step, 'reading', 'the shell ran to the round\'s reading: ' + JSON.stringify(W.NB_HOSTED.state));
  // before any proof the door is outside, as #4009 says
  await assert.rejects(W.fetch(DOOR + '/round', { method: 'POST' }), /asks nobody outside the round \(funnel\.example\.net\)/);
  assert.equal(asked.length, 0);
  // the bridge's net.open: Client.at (the shell's wrapper), then client.openRound -> POST <base>/round
  const client = await C.Client.at({ headers: [], bonds: [] }, {});
  assert.equal(client.base, DOOR);
  await W.fetch(client.base + '/round', { method: 'POST' });
  assert.deepEqual(all.filter((u) => /funnel/.test(u)), [DOOR + '/round'], 'the session\'s ask went to the seat it proved');
  // the other nodes behind the same host, and a third party, are still not asked
  await assert.rejects(W.fetch('https://funnel.example.net/t3-5/round'), /asks nobody outside the round/);
  await assert.rejects(W.fetch('https://example.org/x'), /asks nobody outside the round/);
  assert.equal(asked.length, 1);
});
