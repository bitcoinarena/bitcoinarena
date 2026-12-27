// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-page-h2h-2: ARENA_GAME.result (src/arena-ui/index.html, askSeat) reads each seat's GET /api/round-result with r.json(): no byte
// cap. The RPS client calls it every second for the tab's last hidden move, before and through the reveal window, so ONE seat of seven
// streaming (or gzip-inflating) an endless body makes the tab buffer all of it - the head-to-head copy of revealsOfRound's H2H_REVEALS_CAP
// (#2053) is missing here. Safe behaviour: the page stops reading one seat's answer at a bound and counts that seat as silent.
// The page's own slice, run against a real fetch Response whose body is produced lazily, chunk by chunk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const SLICE = "async (id) => {\n          const h = readHidden().find((x) => x.roundIdHex === id);\n          // THE FIRST SECONDS AFTER THE CLOSE";
const END = 'return best || none;\n        }';
const roundId = 'aa'.repeat(32), mine = '11'.repeat(32), theirs = '22'.repeat(32);
const honest = { players: [{ entry: mine, outcome: null, score: null, signedBy: 0 }, { entry: theirs, outcome: null, score: null, signedBy: 0 }] };
const nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://tn4.example/guardian-${i}`);
const CHUNK = 64 * 1024, TOTAL = 32 * 1024 * 1024, BOUND = 1024 * 1024;

test('q90-2: one seat streaming a 32 MiB /api/round-result is not read past a bound', async () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  const at = html.indexOf(SLICE); assert.ok(at > 0, 'the page holds ARENA_GAME.result');
  const body = html.slice(at, html.indexOf(END, at) + END.length);
  let pulled = 0;
  const big = () => {
    const head = new TextEncoder().encode('{"players":[],"pad":"'), tail = new TextEncoder().encode('"}');
    const pad = new Uint8Array(CHUNK).fill(0x61);
    let sent = 0;
    return new ReadableStream({
      pull(c) {
        if (sent === 0) { c.enqueue(head); pulled += head.length; sent += head.length; return; }
        if (sent >= TOTAL) { c.enqueue(tail); pulled += tail.length; c.close(); return; }
        c.enqueue(pad); pulled += pad.length; sent += pad.length;
      },
    }, { highWaterMark: 0 });
  };
  const fetch = async (url) => (String(url).includes('guardian-3/')
    ? new Response(big(), { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify(honest), { status: 200, headers: { 'content-type': 'application/json' } }));
  const hidden = [{ roundIdHex: roundId, entryIdHex: mine, entryCloseMs: Date.now() - 60000, nodes }];
  const fn = pageFunction(PAGE, ['readHidden', 'resultsSeen', 'revealsSeen', 'game', 'provisional', 'saidProvisionally', 'checkSigned', 'fetch', 'AbortSignal', 'window'], body, '', 'return ');
  const result = fn(() => hidden, new Map(), new Map(), { manifest: { resultType: 3 } }, () => null, (id, p) => p, () => {}, fetch, AbortSignal, {});
  await result(roundId);
  console.log(`  MEASURED bytes the page pulled from the one hostile seat: ${pulled} (bound ${BOUND})`);
  assert.ok(pulled >= CHUNK, `the page read ${pulled} bytes: the hostile seat's answer was never read`);
  assert.ok(pulled <= BOUND + 2 * CHUNK, `the page read ${pulled} bytes of one seat's answer: an answer is cut at a bound, not buffered whole`);
});

// the same door in ARENA_GAME.here (POST /here, every 2 s while the RPS table is shown): (await r.json()).here, no byte cap
test('q90-2b: one seat streaming a 32 MiB POST /here answer is not read past a bound', async () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  const START = 'async (id) => {\n          // SOMEBODY IS AT THIS TABLE', STOP = 'return { others: [...others.values()] };\n        }';
  const at = html.indexOf(START); assert.ok(at > 0, 'the page holds ARENA_GAME.here');
  const body = html.slice(at, html.indexOf(STOP, at) + STOP.length);
  let pulled = 0;
  const pad = new Uint8Array(CHUNK).fill(0x61);
  let sent = 0;
  const stream = new ReadableStream({ pull(c) {
    if (sent === 0) { const h = new TextEncoder().encode('{"here":[],"pad":"'); c.enqueue(h); pulled += h.length; sent += h.length; return; }
    if (sent >= TOTAL) { const t = new TextEncoder().encode('"}'); c.enqueue(t); pulled += t.length; c.close(); return; }
    c.enqueue(pad); pulled += pad.length; sent += pad.length; } }, { highWaterMark: 0 });
  const fetch = async (url) => (String(url).includes('guardian-3/') ? new Response(stream, { status: 200 }) : new Response(JSON.stringify({ here: [] }), { status: 200 }));
  const fn = pageFunction(PAGE, ['window', 'readHidden', 'hereProofs', 'ARENACLIENT', 'fetch', 'AbortSignal'], body, '', 'return ');
  const here = fn({ ARENA_OPPONENT_URL: null, ARENA_BOTS_ON: () => false, sessionStorage: {} }, () => [{ roundIdHex: roundId, nodes }], new Map(),
    { presenceProofFor: () => ({ key: mine, sig: '00'.repeat(64) }) }, fetch, AbortSignal);
  await here(roundId);
  console.log(`  MEASURED bytes the page pulled from the one hostile seat's /here: ${pulled} (bound ${BOUND})`);
  assert.ok(pulled >= CHUNK, `the page read ${pulled} bytes: the hostile seat's /here answer was never read`);
  assert.ok(pulled <= BOUND + 2 * CHUNK, `the page read ${pulled} bytes of one seat's /here answer: an answer is cut at a bound, not buffered whole`);
});
