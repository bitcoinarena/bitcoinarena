// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Audit client a9-3-1 (round 3): THE #2721 PRICE VOTE COUNTS URLS, NOT SEATS. The page's price block (index.html ARENA_PRICES,
// P.watch(named.roundIdHex, named.nodes) at index.html:4130) asks every URL of the join link for GET /price-samples and counts each
// answering URL as one vote: the feed is on/off and a tick's sample is taken when `need` (2) URLs say so and more than say otherwise.
// One box listed under several paths of its own (http://evil/a, /b, ...) - the one-box-many-paths class of #3350/#3574/#3307/#3576 -
// is several voters, so it outvotes the round's honest seats: its made-up sample (with its own copied sigs) goes to the core and into
// the player's signed batch, or its 404s turn the feed off and Unity's own price is applied. The seats that run the feed refuse that
// batch (the #2721 effect), and the honest run is refused.
// Safe: a box's paths are one voice (as seatVoice / the census keys tell seats apart), so the honest seats' feed and price stand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const from = '    (function () {\n      var P = window.ARENA_PRICES';
const at = HTML.indexOf(from); assert.ok(at > 0);
const BLOCK = HTML.slice(at, HTML.indexOf('\n    })();\n', at) + '\n    })();\n'.length);

const HONEST = 8297193, FORGED = 100;
const sig = { key: '01'.repeat(32), signature: '02'.repeat(64) };
const settle = () => new Promise((r) => setTimeout(r, 10));

function rig(answerOf) {
  const calls = [];
  const client = { offered: 0, got: [], submitAttestedSample: (x) => { client.got.push(['sample', x.tick, x.priceCents]); return true; },
    submitAttestedTape: () => true };
  const core = { step: () => { calls.push(['step', client.offered]); client.offered++; },
    submitSample: (st, p) => { calls.push(['sample', client.offered, p]); return true; },
    submitTape: (st, ps) => { calls.push(['tape', client.offered, ps.length]); return true; } };
  const window = { ARENA_CORES: { a: core }, unityInstance: { Module: { blwpNet: { inWorld: true, client } } } };
  const fetch = async (u) => { const a = answerOf(String(u)); return { ok: a.status === 200, status: a.status, json: async () => a.body }; };
  pageFunction(PAGE, ['window', 'ARENACLIENT', 'fetch', 'setInterval', 'clearInterval', 'console', 'AbortSignal'], BLOCK)(
    window, { centsToTapeUnits }, fetch, () => 1, () => {}, { log: () => {} }, { timeout: () => undefined });
  return { P: window.ARENA_PRICES, core, client, calls };
}
const honestBody = { feed: true, samples: [{ tick: 2, priceCents: HONEST, sigs: [sig, sig, sig, sig, sig] }] };


const EVIL = ['http://evil/a', 'http://evil/b', 'http://evil/c', 'http://evil/d'];
const HONEST_SEATS = ['http://seat-1', 'http://seat-2', 'http://seat-3'];

test('audit-client-a9-3-1a: four paths of one box do not outvote three honest seats on a tick\'s price', async () => {
  const evilSig = { key: '03'.repeat(32), signature: '04'.repeat(64) };
  const { P, core, client, calls } = rig((u) => (u.startsWith('http://evil') ? { status: 200, body: { feed: true, samples: [{ tick: 2, priceCents: FORGED, sigs: [evilSig] }] } }
    : { status: 200, body: honestBody }));
  P.watch('ab'.repeat(32), [...HONEST_SEATS, ...EVIL]); await settle();
  for (let i = 0; i < 4; i++) core.step({});
  const applied = calls.filter((c) => c[0] === 'sample').map((c) => c[2]);
  console.log(`FACTS: core got ${JSON.stringify(applied)}; signed into the batch ${JSON.stringify(client.got)}`);
  assert.ok(!client.got.some((g) => g[2] === FORGED), 'one box under four paths put its made-up price into the player\'s batch');
  assert.ok(client.got.some((g) => g[2] === HONEST), 'the three honest seats\' attested price did not reach the batch');
});

test('audit-client-a9-3-1b: four paths of one box answering 404 do not turn the feed off while the round\'s seats run it', async () => {
  const { P, core, calls } = rig((u) => (u.startsWith('http://evil') ? { status: 404, body: {} } : { status: 200, body: honestBody }));
  P.watch('ab'.repeat(32), [...HONEST_SEATS, ...EVIL]);
  core.submitSample({}, 555);
  await settle();
  console.log(`FACTS: heard=${P.heard} feed=${P.feed} active=${P.active}; core calls ${JSON.stringify(calls)}`);
  assert.ok(!calls.some((c) => c[0] === 'sample' && c[2] === 555), 'Unity\'s unattested price reached the core (the feed seats refuse that batch)');
});
