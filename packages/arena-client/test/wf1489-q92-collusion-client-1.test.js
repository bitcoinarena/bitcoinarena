// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 collusion-client #1: the page's price feed (index.html ARENA_PRICES poll) keeps a tick's sample once `need` = min(2, nodes)
// answers serve the same price and no other price is served for that tick yet - and never looks at the tick again (P.samples.has(tick)).
// Two colluding seats of a 7-seat round (two distinct hosts, so not the one-box-many-paths case of #3959) serve a tick AHEAD of the honest
// seats with a made-up price and made-up readings whose median is that price. At that poll the five honest seats have not served the tick
// yet, so 2 votes against 0 win; when the honest seats serve the real price two seconds later, the tick is already kept.
// Safe: a sample served by two seats of seven, before the others answered for that tick, is not what the player's signed batch carries -
// the price applied at that tick is the one the round's honest majority serves.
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

const PRICE = 8297193, FAKE = 100;
const reading = (k, cents) => ({ key: k.repeat(32), priceCents: cents, signature: '03'.repeat(64) });
const honestReadings = (cents) => ['11', '12', '13', '14', '15'].map((k) => reading(k, cents));
const settle = () => new Promise((r) => setTimeout(r, 10));

function rig(answerOf) {
  let again = null;
  const client = { offered: 0, got: [], submitAttestedSample: (x) => { client.got.push(x); return true; }, submitAttestedTape: () => true };
  const core = { step: () => { client.offered++; }, submitSample: () => true, submitTape: () => true };
  const window = { ARENA_CORES: { a: core }, unityInstance: { Module: { blwpNet: { inWorld: true, client } } } };
  const fetch = async (u) => { const a = answerOf(String(u)); return { ok: a.status === 200, status: a.status, json: async () => a.body }; };
  pageFunction(PAGE, ['window', 'ARENACLIENT', 'fetch', 'setInterval', 'clearInterval', 'console', 'AbortSignal'], BLOCK)(
    window, { centsToTapeUnits }, fetch, (fn) => { again = fn; return 1; }, () => {}, { log: () => {} }, { timeout: () => undefined });
  return { P: window.ARENA_PRICES, core, client, poll: () => again() };
}

test('wf1489-q92-collusion-client-1: two colluding seats of seven do not set a tick\'s price by serving it before the honest seats', async () => {
  let honestUpTo = 2;   // the honest seats serve ticks 0..honestUpTo
  const honest = () => ({ feed: true, samples: Array.from({ length: honestUpTo + 1 }, (_, t) => ({ tick: t, priceCents: PRICE, readings: honestReadings(PRICE) })) });
  const evil = { feed: true, samples: [{ tick: 3, priceCents: FAKE, readings: [reading('21', FAKE), reading('22', FAKE), reading('23', FAKE)] }] };
  const nodes = ['http://evil-a.test', 'http://evil-b.test', 'http://s1.test', 'http://s2.test', 'http://s3.test', 'http://s4.test', 'http://s5.test'];
  const { P, core, client, poll } = rig((u) => ({ status: 200, body: u.startsWith('http://evil') ? evil : honest() }));
  P.watch('ab'.repeat(32), nodes); await settle();
  // two seconds later the honest five serve tick 3 with the real price
  honestUpTo = 3; await poll(); await settle();
  for (let i = 0; i < 5; i++) core.step({});
  const at3 = client.got.find((x) => x.tick === 3);
  console.log(`FACTS: kept tick 3 = ${JSON.stringify(P.samples.get(3) && P.samples.get(3).priceCents)}; applied ${JSON.stringify(client.got.map((x) => [x.tick, x.priceCents]))}`);
  assert.ok(at3, 'tick 3 is applied');
  assert.equal(at3.priceCents, PRICE, 'two seats of seven set tick 3\'s price (and readings) in the player\'s signed batch before the honest five answered; the feed seats refuse that batch');
});
