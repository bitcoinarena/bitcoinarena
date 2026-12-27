// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S OWN CANCEL AND SELL OF AN UP OR DOWN ORDER (kanban #3880, #4157, #4161, #4272, #6086), cut out of index.html with what they count seats by (roundSeats, seatsOf), over seats that
// answer as a test says. Used by the four tests of "not on one seat's word". `believesOne`: the same page with the majority taken out - one 2xx is enough - to show that those tests see it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderPlacedSeats } from '../src/market.js';
import { handoffRecordOf, handoffRemember } from '../src/handoff.js';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
function block(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `index.html has no "${head}"`);
  assert.equal(src.indexOf(head, at + 1), -1, `index.html has "${head}" twice`);
  for (let j = src.indexOf('{', at + head.length - 1), depth = 0; j < src.length; j++) {
    if (src[j] === '{') depth++; else if (src[j] === '}' && --depth === 0) return src.slice(at, j + 1);
  }
  throw new Error('unbalanced');
}
export const ENTRY = 'ab'.repeat(32), ROUND = 'cd'.repeat(32);
/**
 * `act` 'cancel' or 'sell' pressed once: `nodes` the seats the order was placed at, `took(node)` whether that one answers 200 (else 503 busy), `known` whether the lobby kept
 * which seats run the round (the handoff's record), `takenBack` a cancel of an order said to be not placed. -> { got, pick, asked }
 */
export async function press(act, { nodes, took, known = false, believesOne = false, takenBack = false }) {
  const pick = { entryIdHex: ENTRY, roundIdHex: ROUND, nodes, order: { limitPrice: 48000 } }, asked = [], kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } };
  if (known) {
    const hosters = nodes.map((origin, i) => ({ node: String(i + 1).padStart(2, '0').repeat(32), endpoint: origin, origin, rank: i + 1 }));
    handoffRemember(store, { round: ROUND, game: 'ee'.repeat(32), entry: ENTRY, session: null, name: '', drawn: hosters.map((h) => h.node), threshold: 5, index: 0, clients: [], hosters, sent: [], expires: Date.now() + 3600000 });
    assert.equal(((handoffRecordOf(store, ROUND) || {}).hosters || []).length, nodes.length, 'the round\'s seats are kept');
  }
  let src = block(html, act === 'sell' ? 'sell: async (entryIdHex, outcome, price, sharesMsat) => {' : 'cancel: async (entryIdHex, made = null) => {').replace(/^\w+: /, '');
  if (believesOne) { const was = src; src = src.replace(/const ok = [^\n]*/, 'const ok = seats.some((r) => r.status >= 200 && r.status < 300);'); assert.notEqual(src, was, 'the majority was found and taken out'); }
  const line = /const roundSeats = \(round\) => \{ try [^\n]*/.exec(html);
  assert.ok(line, 'index.html has no roundSeats of the market');
  const names = {
    window: { ARENA_BROWSER_STORE: () => store }, readPicks: () => (takenBack ? [] : [pick]), orderKeyOf: async () => '00', rememberPick: () => {}, AbortSignal: { timeout: () => undefined }, console,
    crypto: { subtle: { importKey: async () => ({}), sign: async () => new ArrayBuffer(64) } },
    ARENACLIENT: { fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), toHex: (b) => Buffer.from(b).toString('hex'), orderCancelId: () => new Uint8Array(32), orderSellId: () => new Uint8Array(32), orderPlacedSeats, handoffRecordOf },
    fetch: async (url) => { asked.push(url); return took(nodes.find((n) => url.startsWith(`${n}/`))) ? { ok: true, status: 200, text: async () => '' } : { ok: false, status: 503, text: async () => 'busy, try again' }; },
  };
  const f = new Function(...Object.keys(names), `${line[0]}\n${block(html, 'const seatsOf = (round) => {')};\nreturn (${src});`)(...Object.values(names));
  const got = act === 'sell' ? await f(ENTRY, 1, 60000, 10000) : await f(ENTRY, takenBack ? pick : null);
  assert.equal(asked.length, nodes.length, 'every seat of the round was asked once');
  return { got, pick, asked };
}
/** What must hold when only `took` said yes: nothing is marked and nothing is reported done. */
export async function assertNotDone(act, o) {
  for (const known of [false, true]) for (const takenBack of act === 'cancel' ? [false, true] : [false]) {
    const { got, pick } = await press(act, { ...o, known, takenBack }), at = `${known ? 'the round\'s seats known' : 'only the order\'s own list'}${takenBack ? ', taken back' : ''}`;
    assert.equal(pick.order.cancelled, undefined, `the order was marked cancelled (${at})`);
    assert.equal((pick.order.sells || []).length, 0, `the sell was recorded (${at})`);
    assert.equal(got.ok, false, `it was reported done (${at})`);
  }
}
/** The other two halves of each test: a page that believes one seat is caught by it, and more than half of the seats are believed. */
export async function assertBites(act, o) {
  await assert.rejects(assertNotDone(act, { ...o, believesOne: true }), (e) => e.code === 'ERR_ASSERTION' && /was marked cancelled|was recorded/.test(e.message));
  const most = new Set(o.nodes.slice(0, Math.floor(o.nodes.length / 2) + 1));
  for (const known of [false, true]) { const { got, pick } = await press(act, { ...o, known, took: (n) => most.has(n) }); assert.equal(got.ok, true); assert.ok(act === 'sell' ? pick.order.sells.length === 1 : pick.order.cancelled === true); }
}
