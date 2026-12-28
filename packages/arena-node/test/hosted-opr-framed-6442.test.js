// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6442: Orange Pill Run (version 4) runs in the lobby's frame, under the lobby's bar. Its way back is then a message to the lobby and its own
// back line is gone; on a node's address by itself (the whole tab) both are as before. The built scripts, in a sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { clientHtml, scriptsOf } from '../../../tools/hosted-games/client.mjs';

const read = (f) => readFileSync(new URL(`../../../tools/hosted-games/${f}`, import.meta.url), 'utf8');
const RID = 'ab'.repeat(32), BACK = 'https://lobby.example/', ORIGIN = 'https://lobby.example';

/** hosted.js and the game script over a stand-in page whose parent is the lobby (`framed`) or itself; the round is never read. */
function page({ framed }) {
  const els = new Map(), posted = [], assigned = [];
  const make = (id) => { const o = { id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, onclick: null, addEventListener() {}, setAttribute() {}, getAttribute: () => null,
    remove() {}, appendChild() {}, classList: { add() {}, remove() {}, toggle() {} }, getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) };
    return new Proxy(o, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? () => make(`${id}.${k}`) : undefined) }); };
  const el = (id) => { if (!els.has(id)) els.set(id, make(id)); return els.get(id); };
  const h = { v: 1, round: RID, game: 'cd'.repeat(32), entry: 'ef'.repeat(32), hoster: '01'.repeat(32), rank: 1, back: BACK, committee: [{ endpoint: 'https://n1.example' }, { endpoint: 'https://n2.example' }], session: '00', expires: 2e12 };
  const document = { hidden: false, body: make('body'), documentElement: make('root'), createElement: () => make('new'), addEventListener() {}, getElementById: el, querySelector: () => null };
  const W = { document, addEventListener() {}, removeEventListener() {}, sessionStorage: { getItem: () => JSON.stringify(h), setItem() {}, removeItem() {} }, matchMedia: () => ({ matches: false }) };
  const getComputedStyle = () => ({ getPropertyValue: () => '' });
  W.window = W; W.parent = framed ? { postMessage: (m, o) => posted.push({ m, o }) } : W;
  W.ARENACLIENT = { handoffDecode: () => ({ ok: false, why: 'none' }), handoffCheck: (x) => ({ ok: true, handoff: x }), handoffReturnUrl: (x) => `${x.back}?returned=${x.round}`,
    fromHex: () => new Uint8Array(48), fetchGames: () => new Promise(() => {}), joinFromQuery: () => new Promise(() => {}) };
  const ctx = { window: W, document, getComputedStyle, addEventListener() {}, requestAnimationFrame() {}, matchMedia: W.matchMedia, location: { pathname: `/play/${RID}`, hash: '', assign: (u) => assigned.push(u) },
    history: { replaceState() {}, back() {} }, crypto: { subtle: { importKey: () => new Promise(() => {}) } }, console: { log() {}, warn() {} }, navigator: {},
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL, Date, Math, Promise, JSON, Object, Array, Error, Number, String, Map, Set, Uint8Array, ArrayBuffer, DataView, BigInt, TextEncoder, TextDecoder };
  runInNewContext(read(scriptsOf('orange-pill-run').find((s) => s.key === 'hosted').path.replace('tools/hosted-games/', '')), ctx);
  runInNewContext(read('opr.js'), ctx);
  return { el, posted, assigned };
}

test('#6442 framed: its own back line is gone and the result\'s button posts the way back to the lobby; nothing is loaded in the frame', () => {
  const p = page({ framed: true });
  assert.equal(p.el('back').hidden, true);
  p.el('againBtn').onclick();
  assert.equal(p.assigned.length, 0);
  assert.equal(p.posted.length, 1);
  assert.equal(p.posted[0].o, ORIGIN);
  assert.deepEqual({ ...p.posted[0].m }, { type: 'arena-hosted-back', v: 1, round: RID, url: `${BACK}?returned=${RID}`, why: 'the player' });
});

test('#6442 by itself in the tab: the back line stands and goes to the lobby\'s address, as before', () => {
  const p = page({ framed: false });
  assert.equal(p.el('back').hidden, false);
  p.el('back').onclick();
  assert.deepEqual(p.assigned, [`${BACK}?returned=${RID}`]);
  assert.equal(p.posted.length, 0);
});

test('#6442 the built client hides only what is framed: the line stands in the HTML', () => {
  assert.match(clientHtml('orange-pill-run').toString('utf8'), /<button id="back" type="button">Back to the lobby<\/button>/);
});
