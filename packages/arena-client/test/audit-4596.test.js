// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4596 (wf20 d0-pat-installer #1, P8, P11): "MY NODE IS OFFLINE" ON THE ARENA SITE (src/arena-ui/offline/index.html, mounting the same
// EmergencyPage as a node's /Dashboard/emergency) asks every seat GET /emergency-departures?key=<emergency key> at once and takes THE FIRST
// seat that answers 200: its `named` (which node the code belongs to) and its `tip` (the block the owner's leave request is signed at) are
// used as sent. One node in the hint set that answers at once - { named: null } or a tip outside the seats' window - stops the owner's
// emergency leave every time: the page says "No node of the census names this emergency code" (or the signed request is refused by every
// seat as ahead of / older than their tip). A guardian whose owner cannot leave in time is judged abandoned and slashed.
// SAFE: one seat's answer alone does not decide which node the code names nor the block the request is signed at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/offline/index.html', import.meta.url), 'utf8');
const from = HTML.indexOf('<script type="module">');
const SRC = HTML.slice(from + '<script type="module">'.length, HTML.indexOf('</script>', from)).replace("import './react.js';", '');

const VICTIM = 'ab'.repeat(32), KEY = 'cd'.repeat(32), TIP = 120000;
const honestBody = { node: '11'.repeat(32), tip: TIP, named: { node: VICTIM, endpoint: 'https://victim.example', operatorId: '', roles: ['game'], guardianOf: ['ee'.repeat(32)], held: false }, requests: [] };

function mountPage(seatBodies) {
  let props = null;
  const window = { ARENACLIENT: { gatherHints: async () => ({ nodes: Object.keys(seatBodies) }), BOOTSTRAP_HINTS: [], localHostName: () => false }, ARENA_CURVE: {},
    ArenaEmergency: { mount: (_el, p) => { props = p; } } };
  const localStorage = { getItem: () => null };
  const fetch = (url) => {
    const seat = Object.keys(seatBodies).find((s) => url.startsWith(s));
    const { body, delayMs } = seatBodies[seat];
    return new Promise((ok) => setTimeout(() => ok({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }), delayMs));
  };
  const document = { getElementById: () => ({}) };
  const location = { hostname: 'bitcoinarena.io' };
  new Function('window', 'localStorage', 'fetch', 'document', 'location', SRC)(window, localStorage, fetch, document, location);
  return props;
}

test('one seat answering first with named: null does not hide the owner\'s node from the emergency leave', async () => {
  const props = mountPage({
    'https://hostile.example': { body: { node: '99'.repeat(32), tip: TIP, named: null, requests: [] }, delayMs: 0 },
    'https://seat1.example': { body: honestBody, delayMs: 30 },
    'https://seat2.example': { body: honestBody, delayMs: 30 },
    'https://seat3.example': { body: honestBody, delayMs: 30 },
  });
  assert.ok(props && typeof props.get === 'function', 'the page mounts the emergency component');
  const r = await props.get(`/emergency-departures?key=${KEY}`);
  assert.ok(r && r.named && r.named.node === VICTIM, `the census node three seats name for the code is found (got named=${JSON.stringify(r && r.named)})`);
});

test('one seat answering first with a tip far ahead does not set the block the leave request is signed at', async () => {
  const props = mountPage({
    'https://hostile.example': { body: { ...honestBody, tip: TIP + 5000 }, delayMs: 0 },
    'https://seat1.example': { body: honestBody, delayMs: 30 },
    'https://seat2.example': { body: honestBody, delayMs: 30 },
    'https://seat3.example': { body: honestBody, delayMs: 30 },
  });
  const r = await props.get(`/emergency-departures?key=${KEY}`);
  assert.equal(r.tip, TIP, 'the tip the honest seats agree on (every seat refuses a request posted ahead of its tip)');
});
