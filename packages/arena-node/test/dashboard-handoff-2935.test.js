// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2935 (feedback #264): the dashboard's #owner-handoff took an owner seed from ANY page that opened it and wrote it over the key this
// browser kept - the owner page's guards of #1433 were missing here. The handoff runs as the page serves it (dashboardHtml), on fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardHtml } from '../src/dashboard.js';

const html = dashboardHtml();
const a = html.indexOf("if(location.hash==='#owner-handoff'"), b = html.indexOf("window.opener.postMessage({type:'arena-owner-ready'},'*')}", a);
const code = html.slice(a, b) + "window.opener.postMessage({type:'arena-owner-ready'},'*')}";

// kanban #4860 (prepub K-03): the installer hands over the owner key and developer key the words derive (kind owner), never the seed
const OWNER = { type: 'arena-owner-key', kind: 'owner', secret: 'ab'.repeat(32), dev: 'cd'.repeat(32) };
const KEPT = JSON.stringify({ how: 'owner', secret: 'ab'.repeat(32), dev: 'cd'.repeat(32) });
function run(origin, kept = {}, data = OWNER) {
  const store = { ...kept }, opener = { postMessage() {} };
  let on = null;
  const window = { opener }, location = { hash: '#owner-handoff', pathname: '/node/x/dashboard', search: '' };
  const localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  new Function('window', 'location', 'localStorage', 'addEventListener', 'history', code)(window, location, localStorage, (t, f) => { on = f; }, { replaceState() {} });
  on({ source: opener, origin, data });
  return store;
}

test('#2935 a seed from a foreign site is never kept', () => {
  assert.deepEqual(run('https://evil.example'), {});
  assert.deepEqual(run('http://127.0.0.1.evil.example'), {});
});

test('#2935 a seed never replaces a key already kept', () => {
  assert.deepEqual(run('http://127.0.0.1:18080', { 'arena-owner-nostr:/node/x': 'kept' }), { 'arena-owner-nostr:/node/x': 'kept' });
});

test('#2935 the installer on this machine still hands the key over', () => {
  assert.deepEqual(run('http://127.0.0.1:18080'), { 'arena-owner-nostr:/node/x': KEPT });
  assert.deepEqual(run('http://localhost:5173'), { 'arena-owner-nostr:/node/x': KEPT });
});

test('#4860 a master seed handed over is never kept', () => {
  assert.deepEqual(run('http://127.0.0.1:18080', {}, { type: 'arena-owner-key', kind: 'seed', seed: 'ab'.repeat(32) }), {});
});
