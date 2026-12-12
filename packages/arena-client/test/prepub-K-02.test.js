// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-02 (kanban #4859): the login page handed the wallet seed (its "boot") and the wallet's store to whatever document sat in its
// sandboxed frame - its only check, ev.source === frame.contentWindow, stays true after the frame navigates. Now the boot goes out once per
// frame, and an app that asks for it gets a MessageChannel port with the boot: from then on only that port is heard, so a document the frame
// navigated to (same contentWindow, no port) gets neither the seed nor the store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as V from '../src/verify-page.js';

const P = 'arena-frame/1';
const SEED = 'ab'.repeat(32);
const BOOT = { t: 'boot', config: {}, wallet: { seed: SEED } };
const tick = () => new Promise((r) => setTimeout(r, 20));

// the frame's window as the page sees it: one WindowProxy whatever document is in it
function frameWindow() {
  const got = [];
  return { got, postMessage(m, to, transfer) { got.push({ m: structuredClone(m), to, port: transfer && transfer[0] }); } };
}

test('K-02: a document the frame navigated to gets no second boot (no seed) and no store - the app speaks over its port', async () => {
  assert.equal(typeof V.frameLink, 'function', 'verify-page.js has no frameLink (the frame line is not bound to the app\'s document)');
  const win = frameWindow(), heard = [];
  const link = V.frameLink(win, { onMessage: (m) => heard.push(m) });
  // nothing but "ready" before the boot
  assert.equal(link.fromWindow({ source: win, data: { proto: P, t: 'store-get', key: 'arena-frame.index' } }), null);
  // the app's ready, from another window: not taken
  assert.equal(link.fromWindow({ source: {}, data: { proto: P, t: 'ready', port: 1 } }), null);
  const ready = link.fromWindow({ source: win, data: { proto: P, t: 'ready', port: 1 } });
  assert.equal(ready.t, 'ready');
  assert.equal(link.boot(BOOT, ready), true);
  assert.equal(win.got.length, 1);
  assert.equal(win.got[0].m.wallet.seed, SEED);
  assert.ok(win.got[0].port, 'the boot carries no port');
  assert.equal(link.ported, true);
  // the app, over its port: heard, and answered over the port only
  const app = win.got[0].port;
  const back = [];
  app.onmessage = (e) => back.push(e.data);
  app.postMessage({ proto: P, t: 'store-get', key: 'arena-frame.index', id: 'x' });
  await tick();
  assert.deepEqual(heard.map((m) => m.t), ['store-get']);
  link.send({ t: 'store-value', key: 'arena-frame.index', value: 'v', id: 'x' });
  await tick();
  assert.equal(back.length, 1);
  assert.equal(win.got.length, 1, 'an answer went to the frame\'s window (whatever document is in it)');
  // THE ATTACK: the frame navigates (a link, a redirect); the new document posts on the window - same source as the app's
  assert.equal(link.fromWindow({ source: win, data: { proto: P, t: 'ready', port: 1 } }), null, 'a second ready was taken');
  assert.equal(link.boot(BOOT, { t: 'ready', port: 1 }), false, 'a second boot went out');
  for (const t of ['store-get', 'store-put', 'store-del', 'open-round', 'sign-out', 'confirm-out']) {
    assert.equal(link.fromWindow({ source: win, data: { proto: P, t, key: 's1', value: 'x' } }), null, `${t} on the window was taken`);
  }
  assert.equal(win.got.length, 1, 'the frame\'s window was sent something after the boot');
  link.close();
  app.close();
});

test('K-02: an app of an older release (no port: 1) still runs - one boot only, the window line after it', () => {
  const win = frameWindow();
  const link = V.frameLink(win);
  const ready = link.fromWindow({ source: win, data: { proto: P, t: 'ready' } });
  assert.ok(ready);
  assert.equal(link.boot(BOOT, ready), true);
  assert.equal(win.got[0].port, undefined);
  assert.equal(link.ported, false);
  assert.equal(link.fromWindow({ source: win, data: { proto: P, t: 'ready' } }), null, 'a second ready was taken');
  assert.equal(link.boot(BOOT, { t: 'ready' }), false, 'the seed went out twice');
  assert.equal(link.fromWindow({ source: win, data: { proto: P, t: 'store-get', key: 's1' } }).t, 'store-get');
  link.send({ t: 'store-value', key: 's1', value: null });
  assert.equal(win.got.length, 2);
  link.close();
  link.send({ t: 'store-value', key: 's1', value: null });
  assert.equal(link.fromWindow({ source: win, data: { proto: P, t: 'store-get', key: 's1' } }), null, 'a closed line still answers');
  assert.equal(win.got.length, 2);
});

test('K-02: the app asks for a port, and once given one speaks only over it', () => {
  const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const FRAME = /<script id="arena-frame">([\s\S]*?)<\/script>/.exec(PAGE);
  const timers = [], sent = [], viaPort = [], listeners = {};
  const doc = { written: [], readyState: 'complete', addEventListener() {}, write(s) { this.written.push(s); }, open() {}, close() {},
    querySelector: () => null, head: { innerHTML: '' }, documentElement: { getAttribute: () => 'en' } };
  const parent = { postMessage: (m) => sent.push(structuredClone(m)) };
  const w = { document: doc, navigator: { locks: { request() {} } }, console: { log() {}, warn() {}, error() {} },
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {},
    addEventListener: (n, f) => (listeners[n] = listeners[n] || []).push(f), dispatchEvent() {},
    CustomEvent: class {}, Object, JSON, Map, Set, Array, String, Number, Math, top: {}, parent };
  w.window = w;
  vm.runInContext(FRAME[1], vm.createContext(w));
  assert.deepEqual(sent, [{ t: 'ready', port: 1, proto: P }]);
  const port = { postMessage: (m) => viaPort.push(structuredClone(m)), onmessage: null };
  for (const f of listeners.message) f({ source: parent, data: { proto: P, ...BOOT }, ports: [port] });
  assert.equal(sent.length, 1, 'the app still posts on the parent window after it got a port');
  assert.deepEqual(viaPort.map((m) => m.t), ['store-get']);
  assert.equal(typeof port.onmessage, 'function');
  // the index answered over the port: the app goes on
  port.onmessage({ data: { proto: P, t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: JSON.stringify({ next: 2, slots: { 'arena.history': 's1' } }) } });
  assert.deepEqual(viaPort.map((m) => m.key), ['arena-frame.index', 's1']);
  // the window line is not heard any more
  for (const f of listeners.message) f({ source: parent, data: { proto: P, t: 'store-value', key: 's1', id: 'arena-frame:arena.history', value: 'w' } });
  assert.equal(viaPort.length, 2);
});
